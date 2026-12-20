import { isLocale } from '../locale.ts'
import { AIChatAgent, type ChatResponseResult, type OnChatMessageOptions } from '@cloudflare/ai-chat'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { type AgentContext, type Connection, type ConnectionContext } from 'agents'
import { classifyProviderError, hasPendingToolInteraction, withoutContinueCheckpoint } from 'agents/chat'
import { createAI, type CloudflareLanguageModelId } from 'agents/models/ai-sdk'
import { convertToModelMessages, createUIMessageStreamResponse, InvalidToolInputError, isToolUIPart, stepCountIs, streamText } from 'ai'
import { applyAtFinish, requiresApproval, settleTruncatedTools } from './agent/apply.ts'
import { instructions, prompts, recentHistory, stepMessages } from './agent/context.ts'
import { matchesReview, parseFrame, parseSubmission, route, validSelection, type Draft } from './agent/protocol.ts'
import { Conversations } from './agent/sessions.ts'
import { workspaceTools, type Shell } from './agent/tools.ts'
import { createShell } from './sandbox/index.ts'
import { DocumentStore } from './documents.ts'
import { proposal } from './proposals.ts'
import type { Env } from './env.ts'
import { HttpError, json, ok, readJson } from './http.ts'

const CHAT = 'undoc:chat'
const DOCS = 'undoc:docs'
const DRAFT = 'undoc:draft'
const unavailable = 'AI is disabled. Configure AI_MODEL and a Workers AI binding or an OpenAI-compatible URL and API key.'
const busy = 'Finish the current conversation or review before switching or sending a new message.'
type Identity = { user: string, session: string, space: string }

function modelFor(env: Env) {
  const model = env.AI_MODEL?.trim()
  if (!model) return
  if (env.AI) return createAI({ binding: env.AI })(model as CloudflareLanguageModelId)
  if (env.AI_BASE_URL && env.AI_API_KEY) {
    return createOpenAICompatible({
      name: 'undoc', baseURL: env.AI_BASE_URL, apiKey: env.AI_API_KEY,
    }).chatModel(model)
  }
}

function send(connection: Connection, message: Parameters<AIChatAgent['broadcast']>[0]) {
  try { connection.send(message) } catch { /* disconnected during fan-out */ }
}

export class SpaceDO extends AIChatAgent<Env> {
  // In ai-chat 0.13 the SDK persists each turn on its own durable task
  // lane, including stream chunks, recovery alarms and legacy runFiber recovery.
  override chatRecovery = { maxAttempts: 4, noProgressTimeoutMs: 180_000 }
  override chatStreamStallTimeoutMs = 90_000
  override waitForMcpConnections = false as const
  override messageConcurrency = 'drop' as const
  protected shell?: Shell
  private docs: DocumentStore
  private chats: Conversations
  private admitting = false
  private destroyed = false

  constructor(ctx: AgentContext, env: Env) {
    super(ctx, env)
    this.docs = new DocumentStore(ctx.storage, () => this.notify('docs-changed'))
    this.chats = new Conversations(ctx.storage, this.sessions)

    // AIChatAgent decorates these methods *in its constructor*. Intercept
    // before those wrappers see an observer or client-controlled history.
    const connect = this.onConnect.bind(this)
    const dispatch = this.onMessage.bind(this)
    const close = this.onClose.bind(this)
    this.onConnect = async (socket, context) => {
      const headers = context.request.headers
      const identity = { user: headers.get('x-undoc-user')!, space: headers.get('x-undoc-space')!,
        session: headers.get('x-undoc-session')! }
      socket.setState(identity)
      // A membership change could already have sent its revoke between
      // Worker authorization and socket acceptance. Do not include the new
      // socket in the chat fan-out before its live grant has been checked.
      if (!await this.accessLocale(identity, socket.tags.includes(CHAT))) {
        return socket.close(1008, 'Access expired')
      }
      socket.setState({ ...identity, admitted: true })
      if (this.#isChat(socket)) await connect(socket, context)
    }
    this.onMessage = async (socket, raw) => {
      if (!this.#isChat(socket)) return socket.close(1008, 'Read-only connection')
      const frame = parseFrame(raw)
      if (!frame) return socket.close(1008, 'Invalid chat frame')
      if (frame.type === 'cf_agent_stream_resume_request' || frame.type === 'cf_agent_stream_resume_ack' ||
          frame.type === 'cf_agent_chat_request_cancel') {
        if (!await this.authorized(socket)) return socket.close(1008, 'Access expired')
        return dispatch(socket, JSON.stringify(frame))
      }
      const refuse = (reason: string) => {
        if (frame.type === 'cf_agent_use_chat_request') {
          send(socket, JSON.stringify({ type: 'cf_agent_use_chat_response', id: frame.id,
            body: reason, done: true, error: true }))
        } else {
          send(socket, JSON.stringify({ type: 'cf_agent_chat_messages', messages: this.messages }))
        }
      }
      // Only gate admission and session changes. Never hold a lock over a
      // model stream, a review wait, or the ability to stop/reconnect.
      if (this.admitting || this.chats.switching) return refuse(busy)
      this.admitting = true
      try {
        const locale = await this.authorized(socket)
        if (!locale) return socket.close(1008, 'Access expired')
        if (frame.type === 'cf_agent_use_chat_request') {
          if (!modelFor(this.env)) return refuse(unavailable)
          if (this.pending()) return refuse(busy)
          const submission = parseSubmission(frame.init.body)
          if (!submission || (submission.sessionId && submission.sessionId !== this.chats.activeId)) {
            return refuse('Invalid conversation')
          }
          const { message } = submission
          if (message.id === 'cf_continue_checkpoint' ||
              await this.sessions.session().getMessage(message.id)) return refuse('Invalid or duplicate message')
          this.preserveLegacy()
          const previous = this.draft
          if (previous) await this.discard(previous)
          if (!this.#isChat(socket)) return
          if (this.chats.bind(locale)) this.notify('sessions-changed')
          // Bind the authenticated actor and policy to this question only.
          // Never trust or forward an identity, run ID or policy from the body.
          const { user, session, space } = socket.state as Identity
          this.saveDraft({
            runId: crypto.randomUUID(), questionId: message.id, requestId: frame.id,
            ...(!requiresApproval(this.env.AI_REQUIRE_APPROVAL) && { auto: { actor: {user, session, space} } }),
          })
          const body = JSON.stringify({ trigger: 'submit-message', messages: [message] })
          return await dispatch(socket, JSON.stringify({ ...frame, init: { method: 'POST', body } }))
        }
        // Approval can arrive while the assistant's final chunk is flushing.
        if (this._openChatTurns().length) {
          await this.waitUntilStable({ timeout: 3000, pendingInteraction: () => false })
        }
        const draft = this.draft
        if (!draft?.review || this._openChatTurns().length ||
          !matchesReview(this.messages.at(-1), draft, frame, 'approval-requested') ||
          !validSelection(frame, await this.docs.changes(draft.runId))) return refuse(busy)
        if (!this.#isChat(socket)) return
        draft.review.decision = frame
        this.saveDraft(draft)
        await dispatch(socket, JSON.stringify({ ...frame, autoContinue: true }))
      } finally {
        this.admitting = false
      }
    }
    this.onClose = (socket, ...args) => {
      if (socket.tags.includes(CHAT)) return close(socket, ...args)
    }
  }

  private get draft() { return this.ctx.storage.kv.get<Draft>(DRAFT) }
  private saveDraft(draft: Draft) { this.ctx.storage.kv.put(DRAFT, draft) }

  private pending() {
    return this._openChatTurns().length > 0 || this.hasPendingInteraction()
  }

  // Older truncated replies can end with input-available. All our tools
  // execute on the server, so only approvals can be waiting for a client.
  protected override hasPendingInteraction() {
    return hasPendingToolInteraction({
      messages: this.messages, streaming: null, clientToolNames: new Set(), clientAnswerableToolNames: new Set(),
    })
  }

  private async accessLocale(state: Identity, chat: boolean) {
    if (!state.session) return
    const row = await this.env.DB.prepare(`SELECT COALESCE(locale, 'zh-CN') AS locale FROM sessions JOIN space_access USING(user_id)
      LEFT JOIN user_profiles USING(user_id)
      WHERE token_hash=? AND user_id=? AND space_id=? AND expires_at>? AND (?=0 OR role IN ('owner','editor'))`)
      .bind(state.session, state.user, state.space, Date.now(), Number(chat)).first('locale')
    return isLocale(row) ? row : undefined
  }

  private async authorized(socket: Connection) {
    const locale = await this.accessLocale(socket.state as Identity, true)
    return this.#isChat(socket) ? locale : undefined
  }

  private preserveLegacy() {
    if (!this.chats.locale && (this.draft || this.messages.length || this.chats.summary)) this.chats.bind('legacy')
  }

  override async onStart() {
    await this.chats.resume()
    this.preserveLegacy()
    if (!this.pending() && this.draft) await this.discard(this.draft)
  }

  override async fetch(request: Request) {
    const target = route(request)
    if (!target || this.destroyed) return json({ error: 'Forbidden' }, 403)
    // Reconnecting sockets and history reads may race a switch by another
    // editor while the document observer is offline. Older clients omit it.
    const expected = new URL(request.url).searchParams.get('sessionId')
    if ((target === 'chat' || target === 'history') && expected && expected !== this.chats.activeId) {
      return json({error: 'Invalid conversation'}, 409)
    }
    if (request.headers.get('upgrade')) {
      // Neither the connection id (also a socket tag) nor a different
      // transport may be selected by the client.
      const url = new URL(request.url)
      url.search = ''
      request = new Request(url, request)
    }
    if (this.chats.switching && ['chat','sessions','history'].includes(target)) return json({error: busy}, 409)
    return super.fetch(request)
  }

  override getConnectionTags(_socket: Connection, {request}: ConnectionContext) {
    const user = 'user:' + request.headers.get('x-undoc-user')
    return route(request) === 'chat' ? [CHAT, user, this.chats.activeId] :
      [DOCS, user, request.headers.get('x-undoc-role')!]
  }

  // Agents wraps named prototype methods to read the current invocation.
  // In a chat turn that reads the lazy connection getter, which calls
  // getConnections() again. Keep its predicate outside those wrappers.
  #isChat(socket: Connection) {
    return !this.destroyed && socket.readyState === 1 && (socket.state as {admitted?: boolean} | null)?.admitted === true &&
      !this.chats.switching && socket.tags.includes(CHAT) &&
      socket.tags.includes(this.chats.activeId)
  }

  override *getConnections<T = unknown>(tag?: string): Iterable<Connection<T>> {
    for (const socket of super.getConnections<T>(tag ?? CHAT)) if (this.#isChat(socket)) yield socket
  }

  override getConnection<T = unknown>(id: string) {
    const socket = super.getConnection<T>(id)
    return socket && this.#isChat(socket) ? socket : undefined
  }

  override broadcast(message: Parameters<AIChatAgent['broadcast']>[0], without?: string[]) {
    for (const socket of this.getConnections()) if (!without?.includes(socket.id)) send(socket, message)
  }

  private notify(type: 'docs-changed' | 'sessions-changed') {
    for (const socket of super.getConnections(DOCS)) {
      if (type === 'sessions-changed' && socket.tags.includes('viewer')) continue
      send(socket, JSON.stringify({type}))
    }
  }

  override async onRequest(request: Request) {
    switch (route(request)) {
      case 'destroy':
        this.destroyed = true
        for (const socket of super.getConnections()) socket.close(1001, 'Space deleted')
        // Calling destroy() inline aborts the invoking fetch before the
        // platform sees its acknowledgement. The SDK persists a tombstone
        // and a short alarm, and retries teardown on the next wake.
        await this._cf_scheduleDestroy()
        return ok()
      case 'revoke': {
        const user = request.headers.get('x-undoc-user')
        const session = request.headers.get('x-undoc-session')
        if (!user) return json({error: 'Missing user'}, 400)
        for (const socket of [...super.getConnections<Identity>('user:' + user)]) {
          if (session && socket.state?.session !== session) continue
          socket.close(1008, 'Access changed')
        }
        return ok()
      }
      case 'propose': return proposal(this.docs, request, true, () => this.notify('docs-changed'))
      case 'decide': return proposal(this.docs, request, false, () => this.notify('docs-changed'))
      case 'documents': {
        if (request.method === 'GET' && request.headers.get('x-undoc-role') === 'owner' &&
          new URL(request.url).pathname.endsWith('/docs/tree')) {
          const proposals = this.ctx.storage.sql.exec<{runId: string, path: string}>(
            "SELECT s.run_id AS runId, path FROM staging_files s JOIN document_runs r USING(run_id) WHERE r.state='frozen' AND s.run_id GLOB 'mcp-*' ORDER BY mtime_ms"
          ).toArray()
          if (proposals.length) return json({ files: await this.docs.list(), proposals })
        }
        return this.docs.handle(request)
      }
      case 'sessions': return this.sessionRequest(request)
      default: return json({error: 'Not found'}, 404)
    }
  }

  private async sessionRequest(request: Request) {
    if (request.method === 'POST') {
      let options
      try { options = await readJson(request) } catch (error) {
        if (error instanceof HttpError) return json({error: error.message}, error.status)
        throw error
      }
      const {id, title} = options
      const locale = request.headers.get('x-undoc-locale')
      if (!isLocale(locale) || (id !== undefined && typeof id !== 'string') ||
        (title !== undefined && (typeof title !== 'string' || title.length > 120))) {
        return json({error: 'Invalid conversation'}, 400)
      }
      if (this.admitting || this.pending()) return json({error: busy}, 409)
      this.admitting = true
      try {
        if (!await this.chats.switchTo({id, locale, title: title?.trim()})) return json({error: 'Conversation not found'}, 404)
        this.preserveLegacy()
        this.notify('sessions-changed')
        for (const socket of super.getConnections(CHAT)) if (!this.#isChat(socket)) socket.close(1000, 'Session changed')
      } finally {
        this.admitting = false
      }
    }
    return json({enabled: !!modelFor(this.env), requireApproval: requiresApproval(this.env.AI_REQUIRE_APPROVAL),
      activeId: this.chats.activeId, sessions: this.chats.list()})
  }

  private async discard(draft: Draft) {
    await this.docs.reject(draft.runId)
    if (this.draft?.runId === draft.runId) this.ctx.storage.kv.delete(DRAFT)
  }

  protected override async onChatResponse(result: ChatResponseResult) {
    const draft = this.draft
    if (!draft || draft.requestId !== result.requestId) return
    if (draft.review && result.message.parts.some(part => isToolUIPart(part) &&
      part.toolCallId === draft.review?.toolCallId && part.state === 'approval-requested')) return
    await this.discard(draft)
  }

  override async onChatMessage(_finish: Parameters<AIChatAgent['onChatMessage']>[0], options?: OnChatMessageOptions) {
    const transcript = withoutContinueCheckpoint(this.messages)
    const goal = transcript.findLast(message => message.role === 'user')
    if (!goal || !options) throw new Error('Missing user question')
    let draft = this.draft
    if (draft && draft.questionId !== goal.id) {
      await this.discard(draft)
      draft = undefined
    }
    const run: Draft = draft ?? { runId: crypto.randomUUID(), questionId: goal.id, requestId: options.requestId }
    run.requestId = options.requestId
    this.saveDraft(run)
    const decision = run.review?.decision
    const authorized = !!decision?.approved && matchesReview(transcript.at(-1), run, decision, 'approval-responded')
    if (decision && !decision.approved) await this.docs.reject(run.runId)
    const model = modelFor(this.env)
    if (!model) throw new Error(unavailable)
    const signal = options.abortSignal ?? new AbortController().signal
    const shell: Shell = (script, abort, workspace) => {
      this.shell ??= createShell(this.env.BUCKET, this.name)
      return this.shell(script, abort, workspace)
    }
    const policy = this.chats.locale ?? 'legacy'
    const language = policy === 'legacy' ? 'en' : policy
    const {tools, requireReview} = workspaceTools(this.docs, run, draft => this.saveDraft(draft), authorized, signal, shell, language)
    const previous = this.chats.summary
    const {recent, through, summary} = recentHistory(this.messages, previous)
    if (through && through !== previous?.through) this.chats.summarize(through, summary)
    const messages = await convertToModelMessages(recent, { ignoreIncompleteToolCalls: true })
    if (summary) messages.unshift({ role: 'user', content: prompts[language].notes + '\n' + summary })
    const prepareMessages = stepMessages(policy)
    const result = streamText({
      model, tools, messages, abortSignal: signal,
      toolCallConcurrency: 1,
      toolApproval: { commit_staging: requireReview },
      stopWhen: stepCountIs(12),
      maxOutputTokens: 4096,
      maxRetries: 2, streamRetries: 1,
      timeout: { stepMs: 120_000 },
      prepareStep: async ({messages}) => {
        const changes = await this.docs.changes(run.runId)
        return {
          instructions: instructions(run.runId, changes, !!decision, !!run.auto, policy, !!run.auto?.summary),
          messages: prepareMessages(messages, changes),
          ...((decision || run.auto?.summary) && { activeTools: [] }),
        }
      },
      onError: () => {}, // Never log upstream request bodies, credentials or document text.
    })
    const stream = result.toUIMessageStream({
      originalMessages: this.messages,
      onError(error) {
        if (InvalidToolInputError.isInstance(error)) return language === 'zh-CN'
          ? '工具参数不完整或格式错误，未执行此操作。'
          : 'The tool received incomplete or invalid arguments and did not run.'
        // SSE carries only text. Preserve the SDK's in-band "overloaded"
        // classification so exhausted 429/5xx retries back off durably.
        const kind = classifyProviderError(error)
        return kind === 'rate_limit' || kind === 'transient'
          ? 'AI provider overloaded. Please retry later.'
          : 'AI request failed. Check the model configuration or retry later.'
      },
    }).pipeThrough(settleTruncatedTools(language))
    const auto = run.auto
    if (!auto) return createUIMessageStreamResponse({ stream })
    const canPublish = async () => !!await this.accessLocale(auto.actor, true) &&
      !this.destroyed && this.draft?.runId === run.runId
    return createUIMessageStreamResponse({
      stream: stream.pipeThrough(applyAtFinish(this.docs, run, signal, canPublish, draft => this.saveDraft(draft), policy)),
    })
  }
}

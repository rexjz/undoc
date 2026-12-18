import type { Sessions, Session } from 'agents/sessions'

type Info = { id: string, title: string, createdAt: number }
type Switch = { to: string, from: string, phase: 'save' | 'load' }
const journal = 'undoc:session-switch'
const current = 'undoc:session'

async function copy(source: Session, target: Session) {
  await target.clearMessages()
  for await (const message of source.history()) await target.appendMessage(message)
}

// AIChatAgent binds its public chat lane to the SDK's default Session.
// Archive other conversations in named SDK Sessions. Each copy has a
// complete durable source, so a wake can safely restart either phase.
export class Conversations {
  constructor(private storage: DurableObjectStorage, private sessions: Sessions) {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS undoc_sessions (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS context_summaries (
      session_id TEXT PRIMARY KEY, through_message_id TEXT NOT NULL,
      summary_text TEXT NOT NULL, token_estimate INTEGER NOT NULL
    )`)
    if (!storage.kv.get(current)) {
      storage.transactionSync(() => storage.kv.put(current, this.create('Chat')))
    }
  }

  private create(title: string) {
    const id = crypto.randomUUID()
    this.storage.sql.exec('INSERT INTO undoc_sessions VALUES (?, ?, ?)', id, title, Date.now())
    return id
  }

  get activeId() {
    return this.storage.kv.get<string>(current)!
  }

  get switching() {
    return !!this.storage.kv.get(journal)
  }

  list() {
    return this.storage.sql.exec<Info>('SELECT * FROM undoc_sessions ORDER BY createdAt DESC').toArray()
  }

  async switchTo(options: { id?: string, title?: string }) {
    const { id, title } = options
    if (id === this.activeId) return true
    if (id !== undefined && !this.storage.sql.exec('SELECT id FROM undoc_sessions WHERE id=?', id).toArray().length) return false
    this.storage.transactionSync(() => {
      const to = id ?? this.create(title || 'New chat')
      this.storage.kv.put<Switch>(journal, { from: this.activeId, to, phase: 'save' })
    })
    await this.resume()
    return true
  }

  async resume() {
    const change = this.storage.kv.get<Switch>(journal)
    if (!change) return
    const live = this.sessions.session()
    if (change.phase === 'save') {
      await copy(live, this.sessions.session(change.from))
      this.storage.kv.put(journal, { ...change, phase: 'load' })
    }
    const archive = this.sessions.session(change.to)
    await copy(archive, live)
    this.storage.transactionSync(() => {
      this.storage.kv.put(current, change.to)
      this.storage.kv.delete(journal)
    })
    await archive.clearMessages()
  }

  get summary() {
    return this.storage.sql.exec<{through: string, summary: string}>(
      'SELECT through_message_id AS through, summary_text AS summary FROM context_summaries WHERE session_id=?',
      this.activeId,
    ).toArray()[0]
  }

  summarize(through: string, summary: string) {
    this.storage.sql.exec('INSERT OR REPLACE INTO context_summaries VALUES (?, ?, ?, ?)',
      this.activeId, through, summary, Math.ceil(summary.length / 3))
  }
}

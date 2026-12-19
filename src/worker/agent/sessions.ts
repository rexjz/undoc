import { clearRecentChatTerminals } from 'agents/chat'
import type { Locale, SessionLocale } from '../../locale.ts'
import type { Sessions, Session } from 'agents/sessions'

type Info = { id: string, title: string, createdAt: number, locale: SessionLocale }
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
    if (!storage.sql.exec('PRAGMA table_info(undoc_sessions)').toArray().some(row => row.name === 'locale')) {
      storage.sql.exec("ALTER TABLE undoc_sessions ADD COLUMN locale TEXT CHECK(locale IN ('zh-CN','en','legacy'))")
    }
    if (!storage.kv.get(current)) {
      storage.transactionSync(() => storage.kv.put(current, this.create('', null)))
    }
  }

  private create(title: string, locale: SessionLocale) {
    const id = crypto.randomUUID()
    this.storage.sql.exec('INSERT INTO undoc_sessions (id,title,createdAt,locale) VALUES (?,?,?,?)', id, title, Date.now(), locale)
    return id
  }

  get activeId() {
    return this.storage.kv.get<string>(current)!
  }

  get locale() {
    return this.storage.sql.exec<{locale: SessionLocale}>(
      'SELECT locale FROM undoc_sessions WHERE id=?', this.activeId,
    ).one().locale
  }

  // Old archives are inspected only once they become live. Never infer
  // language from user text, a viewer's browser, or a reconnect.
  bind(locale: NonNullable<SessionLocale>) {
    return this.storage.sql.exec(
      'UPDATE undoc_sessions SET locale=? WHERE id=? AND locale IS NULL', locale, this.activeId,
    ).rowsWritten > 0
  }

  get switching() {
    return !!this.storage.kv.get(journal)
  }

  list() {
    return this.storage.sql.exec<Info>('SELECT * FROM undoc_sessions ORDER BY createdAt DESC').toArray()
  }

  async switchTo(options: { id?: string, title?: string, locale: Locale }) {
    const { id, title } = options
    if (id === this.activeId) return true
    if (id !== undefined && !this.storage.sql.exec('SELECT id FROM undoc_sessions WHERE id=?', id).toArray().length) return false
    this.storage.transactionSync(() => {
      const to = id ?? this.create(title || '', options.locale)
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
      // The SDK replays the live lane's last error on reconnect. That
      // transient notification belongs to the outgoing conversation only.
      clearRecentChatTerminals(this.storage.kv)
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

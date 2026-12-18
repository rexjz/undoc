import { createHash } from 'node:crypto'
import { handleDocuments } from './documents/http.ts'
import { excerpt, indexed, matchQuery, overlay, schema } from './documents/schema.ts'
import {
  check, encoder, parents, text, validContent, validPath, validRun, validVersion,
} from './documents/validation.ts'

export type Entry = { path: string; type: 'file' | 'dir'; version: number; mtimeMs: number }
export type FileEntry = Entry & { content: string }
export type Hit = { path: string; snippet: string }
export type Change = {
  path: string
  runId: string
  baseVersion: number
  before: string | null
  after: string | null
}
export type Commit = { id: string; author: 'human' | 'agent'; summary: string; createdAt: number }
type Revision = Entry & { id: number; sha256: string; fromSeq: number; untilSeq: number | null }
type Run = { startSeq: number; state: 'open' | 'frozen' | 'closed' }

const fields = 'path,type,version,mtime_ms AS mtimeMs'
const revision = fields + ',id,sha256,from_seq AS fromSeq,until_seq AS untilSeq'
const snapshot = 'from_seq<=?1 AND (until_seq IS NULL OR until_seq>?1)'
const maxChanges = 256
const maxDiffBytes = 2 * 1024 * 1024

/** One instance per space. All validation against current state, writes, indexing
 * and history updates happen synchronously, with no yields inside a mutation. */
export class DocumentStore {
  private readonly storage: DurableObjectStorage
  private readonly sql: SqlStorage
  private readonly notify: () => void

  constructor(storage: DurableObjectStorage, notify: () => void) {
    this.storage = storage
    this.sql = storage.sql
    this.notify = notify
    storage.transactionSync(() => { this.sql.exec(schema) })
  }

  async handle(request: Request): Promise<Response> {
    return handleDocuments(this, request)
  }

  private mutate<T>(callback: () => T): T {
    const result = this.storage.transactionSync(callback)
    // A disconnected socket must not turn a successful write into a retriable failure.
    try { this.notify() } catch { /* best-effort invalidation */ }
    return result
  }

  private latest(path: string): Revision | undefined {
    return this.sql.exec<Revision>(
      `SELECT ${revision} FROM files WHERE path=? ORDER BY version DESC LIMIT 1`, path,
    ).toArray()[0]
  }

  private current(path: string): Revision | undefined {
    const row = this.latest(path)
    return row?.untilSeq == null ? row : undefined
  }

  private head() {
    return this.sql.exec<{ seq: number; id: string }>(
      'SELECT seq,id FROM commits ORDER BY seq DESC LIMIT 1',
    ).toArray()[0]
  }

  private beginCommit(author: Commit['author'], summary: string) {
    const id = crypto.randomUUID()
    const createdAt = Date.now()
    const { seq } = this.sql.exec<{ seq: number }>(
      `INSERT INTO commits(id,parent_id,author,summary,created_at)
       VALUES(?,?,?,?,?) RETURNING seq`,
      id, this.head()?.id ?? null, author, summary, createdAt,
    ).one()
    return { seq, id, createdAt }
  }

  private retire(current: Revision, seq: number): void {
    this.sql.exec('UPDATE files SET until_seq=? WHERE id=?', seq, current.id)
    if (current.type === 'file') this.sql.exec('DELETE FROM files_fts WHERE rowid=?', current.id)
  }

  private index(id: number, path: string, content: string): void {
    this.sql.exec('INSERT INTO files_fts(rowid,path,plain_text) VALUES(?,?,?)',
      id, indexed(path), indexed(content))
  }

  private append(
    commit: { seq: number; createdAt: number }, path: string, type: Entry['type'], content: string,
  ): FileEntry {
    const previous = this.latest(path)
    if (previous && previous.untilSeq === null) this.retire(previous, commit.seq)
    // Versions survive delete/recreate and restore so an old editor can never
    // overwrite a newly created file that happens to occupy the same path.
    const version = (previous?.version ?? 0) + 1
    const hash = createHash('sha256').update(content).digest('hex')
    this.sql.exec('INSERT OR IGNORE INTO blobs(sha256,content) VALUES(?,?)', hash, content)
    const { id } = this.sql.exec<{ id: number }>(
      `INSERT INTO files(path,type,mode,sha256,version,mtime_ms,from_seq)
       VALUES(?,?,?,?,?,?,?) RETURNING id`,
      path, type, type === 'dir' ? 0o755 : 0o644, hash, version, commit.createdAt, commit.seq,
    ).one()
    if (type === 'file') this.index(id, path, content)
    return { path, type, version, mtimeMs: commit.createdAt, content }
  }

  private put(
    commit: { seq: number; createdAt: number }, path: string, type: Entry['type'], content: string,
    baseline?: number,
  ): FileEntry {
    for (const parent of parents(path)) {
      const latest = this.latest(parent)
      // An approved create must not resurrect a folder deleted during review.
      check(baseline === undefined || !latest?.untilSeq || latest.untilSeq <= baseline,
        'Parent directory was deleted: ' + parent, 409)
      const existing = latest?.untilSeq == null ? latest : undefined
      check(existing?.type !== 'file', 'A parent path is a file', 409)
      if (!existing) this.append(commit, parent, 'dir', '')
    }
    return this.append(commit, path, type, content)
  }

  private checkTreeSize(): void {
    const { count, bytes } = this.sql.exec<{ count: number; bytes: number }>(
      `SELECT count(*) AS count, coalesce(sum(length(cast(path AS BLOB))),0) AS bytes
       FROM files WHERE until_seq IS NULL`,
    ).one()
    check(count <= 10000 && bytes <= 2 * 1024 * 1024, 'Document tree is too large', 413)
  }

  async save(path: string, content: string, version: number, type: Entry['type'] = 'file'): Promise<FileEntry> {
    validPath(path)
    validContent(content)
    validVersion(version)
    check(type === 'file' || type === 'dir', 'Invalid file type')
    check(type !== 'dir' || content === '', 'Directory content must be empty')
    return this.mutate(() => {
      const existing = this.current(path)
      check((existing?.version ?? 0) === version, 'File version changed', 409)
      check(!existing || existing.type === type, 'Cannot change file type', 409)
      const commit = this.beginCommit('human', (existing ? 'Update ' : 'Create ') + path)
      const result = this.put(commit, path, type, content)
      if (!existing) this.checkTreeSize()
      return result
    })
  }

  async remove(path: string, version: number): Promise<void> {
    validPath(path)
    check(validVersion(version) > 0, 'Expected a positive version')
    this.mutate(() => {
      const existing = this.current(path)
      check(existing?.version === version, 'File version changed', 409)
      if (existing.type === 'dir') {
        check(!this.hasChildren(path), 'Directory is not empty', 409)
      }
      this.retire(existing, this.beginCommit('human', 'Delete ' + path).seq)
    })
  }

  private hasChildren(path: string, runId?: string): boolean {
    // "/" and "0" are consecutive in SQLite BINARY ordering. Unlike LIKE,
    // this range is case-sensitive and treats '%' and '_' literally.
    const sql = runId === undefined
      ? 'SELECT 1 FROM files WHERE until_seq IS NULL AND path>=? AND path<? LIMIT 1'
      : 'SELECT 1 FROM staging_files WHERE path>=? AND path<? AND run_id=? AND content IS NOT NULL LIMIT 1'
    const params = runId === undefined ? [] : [runId]
    return this.sql.exec(sql, path + '/', path + '0', ...params).toArray().length > 0
  }

  // Capture a baseline even for reads. If the user saves between an AI read and
  // its first write, the draft must not silently adopt the newer base version.
  private run(runId: string): Run {
    validRun(runId)
    this.sql.exec(
      `INSERT OR IGNORE INTO document_runs(run_id,start_seq,state)
       VALUES(?,coalesce((SELECT max(seq) FROM commits),0),'open')`, runId,
    )
    return this.sql.exec<Run>(
      'SELECT start_seq AS startSeq,state FROM document_runs WHERE run_id=?', runId,
    ).one()
  }

  async list(runId?: string): Promise<Entry[]> {
    if (runId === undefined) return this.sql.exec<Entry>(
      `SELECT ${fields} FROM files WHERE until_seq IS NULL ORDER BY path`,
    ).toArray()
    this.run(runId)
    const rows = this.sql.exec<Entry>(
      overlay + 'SELECT path,type,version,mtimeMs FROM visible ORDER BY path', runId,
    ).toArray()
    const entries = new Map(rows.map(row => [row.path, row]))
    for (const { path, mtimeMs } of this.sql.exec<{ path: string; mtimeMs: number }>(
      'SELECT path,mtime_ms AS mtimeMs FROM staging_files WHERE run_id=? AND content IS NOT NULL', runId,
    )) {
      for (const parent of parents(path)) {
        if (!entries.has(parent)) entries.set(parent, { path: parent, type: 'dir', version: 0, mtimeMs })
      }
    }
    return Array.from(entries.values()).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  }

  async read(path: string, runId?: string): Promise<FileEntry | null> {
    validPath(path)
    if (runId !== undefined) {
      this.run(runId)
      const draft = this.sql.exec<{ content: string | null; version: number; mtimeMs: number }>(
        'SELECT content,base_version AS version,mtime_ms AS mtimeMs FROM staging_files WHERE run_id=? AND path=?',
        runId, path,
      ).toArray()[0]
      if (draft) return draft.content === null ? null : {
        path, type: 'file', version: draft.version, mtimeMs: draft.mtimeMs, content: draft.content,
      }
    }
    const file = this.sql.exec<FileEntry>(
      `SELECT ${fields},content FROM files JOIN blobs USING(sha256) WHERE path=? AND until_seq IS NULL`, path,
    ).toArray()[0]
    if (!file && runId !== undefined && this.hasChildren(path, runId)) {
      return { path, type: 'dir', version: 0, mtimeMs: 0, content: '' }
    }
    return file ?? null
  }

  async search(query: string, runId?: string): Promise<Hit[]> {
    check(typeof query === 'string', 'Missing search query')
    if (!query.trim()) return []
    const term = text(query.trim(), 'search query', 256)
    const match = matchQuery(term)
    if (runId !== undefined) this.run(runId)
    // Start at the FTS index and probe visibility only for matches. Joining a
    // materialized overlay here would scan the full tree on every keystroke.
    // Punctuation-only searches (e.g. emoji) have no unicode61 tokens.
    const hits = this.sql.exec<{ path: string; id: number }>(
      `SELECT coalesce(f.path,s.path) AS path, files_fts.rowid AS id FROM files_fts
       LEFT JOIN files f ON f.id=files_fts.rowid AND f.until_seq IS NULL
       LEFT JOIN staging_files s ON s.id=-files_fts.rowid AND s.run_id=?1
       WHERE (${match ? 'files_fts MATCH ?2' : 'instr(files_fts.path,?2) OR instr(files_fts.plain_text,?2)'})
       AND (s.id IS NOT NULL OR (f.id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM staging_files WHERE path=f.path AND run_id=?1
       )))
       ORDER BY ${match ? 'bm25(files_fts,4,1),' : ''} coalesce(f.path,s.path) LIMIT 50`,
      runId ?? null, match || term,
    ).toArray()
    return hits.map(({ path, id }) => {
      const { content } = this.sql.exec<{ content: string }>(id > 0
        ? 'SELECT content FROM files JOIN blobs USING(sha256) WHERE id=?'
        : 'SELECT content FROM staging_files WHERE id=?', Math.abs(id)).one()
      return { path, snippet: excerpt(content, term) }
    })
  }

  private dropDraft(id: number): void {
    this.sql.exec('DELETE FROM files_fts WHERE rowid=?', -id)
    this.sql.exec('DELETE FROM staging_files WHERE id=?', id)
  }

  private assertUnchanged(path: string, baseline: number): Revision | undefined {
    const last = this.latest(path)
    check(!last || (last.untilSeq ?? last.fromSeq) <= baseline, 'File changed during run: ' + path, 409)
    return last?.untilSeq == null ? last : undefined
  }

  async stage(runId: string, path: string, content: string | null): Promise<void> {
    this.stageBatch(runId, new Map([[path, content]]))
  }

  /** Apply a command's entire overlay delta, including index maintenance, before
   * notifying observers. No approval, cancellation or other write can interleave. */
  stageBatch(runId: string, edits: ReadonlyMap<string, string | null>): void {
    validRun(runId)
    check(edits.size <= maxChanges, 'Too many workspace changes', 413)
    if (!edits.size) return
    this.mutate(() => {
      const run = this.run(runId)
      check(run.state === 'open', 'Run already frozen or closed', 409)

      // Remove superseded drafts first so quota and tree checks apply to the
      // final set, even when a rename lists its destination before its source.
      for (const [path, content] of edits) {
        validPath(path)
        if (content !== null) validContent(content)
        const existing = this.sql.exec<{ id: number; runId: string }>(
          'SELECT id,run_id AS runId FROM staging_files WHERE path=?', path,
        ).toArray()[0]
        check(!existing || existing.runId === runId, 'Path reserved by another draft', 409)
        if (existing) this.dropDraft(existing.id)
      }

      let { size, total } = this.sql.exec<{ size: number; total: number }>(
        'SELECT count(*) AS size,coalesce(sum(diff_bytes),0) AS total FROM staging_files',
      ).one()
      const mtime = Date.now()
      for (const [path, content] of edits) {
        const base = this.assertUnchanged(path, run.startSeq)
        check(base?.type !== 'dir', 'Cannot stage a directory as a file', 409)
        const before = base ? this.sql.exec<{ content: string }>(
          'SELECT content FROM blobs WHERE sha256=?', base.sha256,
        ).one().content : null
        if (before === content) continue // Includes cancelling a staged create.
        if (content !== null) {
          check(!this.hasChildren(path, runId), 'Draft path is a directory', 409)
          for (const parent of parents(path)) {
            check(this.current(parent)?.type !== 'file' &&
              !this.sql.exec('SELECT 1 FROM staging_files WHERE path=? AND run_id=?', parent, runId).toArray().length,
            'A parent path is a file', 409)
          }
        }
        const bytes = encoder.encode(before ?? '').length + encoder.encode(content ?? '').length
        size++
        total += bytes
        check(size <= maxChanges && total <= maxDiffBytes, 'Pending review is too large', 413)
        const { id } = this.sql.exec<{ id: number }>(
          `INSERT INTO staging_files(run_id,path,base_version,content,diff_bytes,mtime_ms)
           VALUES(?,?,?,?,?,?) RETURNING id`,
          runId, path, base?.version ?? 0, content, bytes, mtime,
        ).one()
        if (content !== null) this.index(-id, path, content)
      }
    })
  }

  async changes(runId?: string): Promise<Change[]> {
    if (runId !== undefined) validRun(runId)
    // Join the actual base revision even after the live file has changed.
    return this.sql.exec<Change>(
      `SELECT s.path,s.run_id AS runId,s.base_version AS baseVersion,b.content AS before,s.content AS after
       FROM staging_files s LEFT JOIN files f ON f.path=s.path AND f.version=s.base_version
       LEFT JOIN blobs b ON b.sha256=f.sha256
       WHERE (?1 IS NULL OR s.run_id=?1) ORDER BY s.path`, runId ?? null,
    ).toArray()
  }

  /** Called by needsApproval before publishing a diff. The unique run ID is
   * now bound to an immutable set of revisions, even after DO hibernation. */
  async freeze(runId: string): Promise<void> {
    this.storage.transactionSync(() => {
      const run = this.run(runId)
      check(run.state !== 'closed', 'Run already closed', 409)
      check(this.sql.exec('SELECT 1 FROM staging_files WHERE run_id=? LIMIT 1', runId).toArray().length,
        'No pending changes', 409)
      if (run.state === 'open') {
        this.sql.exec("UPDATE document_runs SET state='frozen' WHERE run_id=?", runId)
      }
    })
  }

  private drafts(runId: string, paths?: string[]) {
    const rows = this.sql.exec<{ id: number; path: string; baseVersion: number; content: string | null }>(
      'SELECT id,path,base_version AS baseVersion,content FROM staging_files WHERE run_id=? ORDER BY path',
      runId,
    ).toArray()
    if (paths === undefined) return rows
    check(Array.isArray(paths) && paths.length && paths.length <= maxChanges, 'Invalid path selection')
    const selected = new Set(paths.map(validPath))
    const result = rows.filter(row => selected.has(row.path))
    check(result.length === paths.length, 'Invalid or duplicate selection', 409)
    return result
  }

  private close(runId: string): void {
    // Preserve a small tombstone so a delayed tool call cannot reuse an approval.
    this.sql.exec("UPDATE document_runs SET state='closed' WHERE run_id=?", runId)
  }

  /** Trusted approval handler only. A selection accepts those paths and discards
   * the rest in the same transaction, as promised by the review UI. */
  async commit(runId: string, summary: string, paths?: string[]): Promise<{ id: string; paths: string[] }> {
    text(summary, 'summary', 1024)
    return this.mutate(() => {
      const run = this.run(runId)
      check(run.state === 'frozen', 'Run is not awaiting approval', 409)
      const selected = this.drafts(runId, paths)
      check(selected.length, 'No pending changes', 409)
      const commit = this.beginCommit('agent', summary)
      for (const { path, baseVersion, content } of selected) {
        const base = this.assertUnchanged(path, run.startSeq)
        check((base?.version ?? 0) === baseVersion, 'File version changed: ' + path, 409)
        if (content === null) {
          check(base, 'Deleted file no longer exists', 409)
          this.retire(base, commit.seq)
        } else {
          this.put(commit, path, 'file', content, run.startSeq)
        }
      }
      this.checkTreeSize()
      for (const draft of this.drafts(runId)) this.dropDraft(draft.id)
      this.close(runId)
      return { id: commit.id, paths: selected.map(row => row.path) }
    })
  }

  /** Also safe for cancellation, abandoned runs and replayed cleanup calls. */
  async reject(runId: string, paths?: string[]): Promise<void> {
    this.mutate(() => {
      const run = this.run(runId)
      for (const draft of this.drafts(runId, paths)) this.dropDraft(draft.id)
      const remaining = this.sql.exec('SELECT 1 FROM staging_files WHERE run_id=? LIMIT 1', runId).toArray().length
      // After freeze the only subset decision is commit(..., acceptedPaths).
      // A separate partial rejection would change the set under a pending approval.
      check(!remaining || run.state === 'open', 'Review the frozen set in one decision', 409)
      if (!remaining) this.close(runId)
    })
  }

  private sequence(id: string): number {
    const row = this.sql.exec<{ seq: number }>(
      'SELECT seq FROM commits WHERE id=?', text(id, 'commit ID', 128),
    ).toArray()[0]
    check(row, 'Commit not found', 404)
    return row.seq
  }

  async history(before?: string): Promise<Commit[]> {
    return this.sql.exec<Commit>(
      `SELECT id,summary,author,created_at AS createdAt FROM commits
       WHERE seq<? ORDER BY seq DESC LIMIT 100`, before === undefined ? Number.MAX_SAFE_INTEGER : this.sequence(before),
    ).toArray()
  }

  async restore(id: string, head: string): Promise<void> {
    text(head, 'head', 128)
    this.mutate(() => {
      check(this.head()?.id === head, 'History changed. Refresh before restoring.', 409)
      const seq = this.sequence(id)
      const commit = this.beginCommit('human', 'Restore ' + id)
      // Only rewrite paths that differ, issuing fresh versions to invalidate
      // editors of the replaced files. Pending drafts stay on their old bases.
      const removed = this.sql.exec<Revision>(
        `SELECT ${revision} FROM files f WHERE until_seq IS NULL AND NOT EXISTS (
          SELECT 1 FROM files WHERE path=f.path AND ${snapshot}
        )`, seq,
      ).toArray()
      for (const row of removed) this.retire(row, commit.seq)
      const changed = this.sql.exec<Revision>(
        `SELECT ${revision} FROM files f WHERE ${snapshot} AND NOT EXISTS (
          SELECT 1 FROM files WHERE path=f.path AND until_seq IS NULL
          AND type=f.type AND sha256=f.sha256
        )`, seq,
      ).toArray()
      for (const row of changed) {
        const { content } = this.sql.exec<{ content: string }>(
          'SELECT content FROM blobs WHERE sha256=?', row.sha256,
        ).one()
        this.append(commit, row.path, row.type, content)
      }
    })
  }

  /** Pin the sequence, not a live SQL cursor, across stream pulls. */
  export(): Response {
    const seq = this.head()?.seq ?? 0
    let cursor = ''
    const sql = this.sql
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"files":['))
      },
      pull(controller) {
        const row = sql.exec<FileEntry>(
          `SELECT ${fields},content FROM files JOIN blobs USING(sha256)
           WHERE ${snapshot} AND path>?2 ORDER BY path LIMIT 1`, seq, cursor,
        ).toArray()[0]
        if (!row) {
          controller.enqueue(encoder.encode(']}'))
          controller.close()
          return
        }
        controller.enqueue(encoder.encode((cursor ? ',' : '') + JSON.stringify(row)))
        cursor = row.path
      },
    })
    return new Response(stream, { headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="undoc.json"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    } })
  }
}

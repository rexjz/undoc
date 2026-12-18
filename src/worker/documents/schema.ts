// Intervals are [from_seq, until_seq). This is a normalized snapshot manifest:
// unchanged paths share both a manifest entry and an immutable blob across commits.
// Closing a version never removes it, including when a path is later recreated.
export const schema = `
  CREATE TABLE IF NOT EXISTS commits (
    seq INTEGER PRIMARY KEY,
    id TEXT UNIQUE NOT NULL,
    parent_id TEXT,
    author TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS blobs (
    sha256 TEXT PRIMARY KEY,
    content TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('file','dir')),
    mode INTEGER NOT NULL,
    sha256 TEXT NOT NULL REFERENCES blobs(sha256),
    version INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    from_seq INTEGER NOT NULL REFERENCES commits(seq),
    until_seq INTEGER REFERENCES commits(seq),
    UNIQUE(path, version)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS files_current ON files(path) WHERE until_seq IS NULL;
  CREATE INDEX IF NOT EXISTS files_snapshot ON files(path, from_seq);

  CREATE TABLE IF NOT EXISTS document_runs (
    run_id TEXT PRIMARY KEY,
    start_seq INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open','frozen','closed'))
  );
  CREATE TABLE IF NOT EXISTS staging_files (
    id INTEGER PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    run_id TEXT NOT NULL REFERENCES document_runs(run_id),
    base_version INTEGER NOT NULL,
    content TEXT,
    diff_bytes INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS staging_run ON staging_files(run_id, path);
  CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(path, plain_text, tokenize='unicode61 remove_diacritics 2');
`

// Positive FTS rowids identify current file revisions. Negative ids identify
// drafts, including drafts whose path is currently absent from the official tree.
export const overlay = `
  WITH visible AS (
    SELECT id, path, type, version, mtime_ms AS mtimeMs
    FROM files f
    WHERE until_seq IS NULL AND NOT EXISTS (
      SELECT 1 FROM staging_files s WHERE s.run_id=?1 AND s.path=f.path
    )
    UNION ALL
    SELECT -id, path, 'file', base_version, mtime_ms
    FROM staging_files WHERE run_id=?1 AND content IS NOT NULL
  )
`

// unicode61 treats a sentence without spaces as one token. Separate characters
// in these scripts on both sides of MATCH so a substring is a phrase of tokens.
// Keep unmodified text for reading, diffs, snippets and export.
export function indexed(value: string): string {
  return value.normalize('NFC').replace(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu,
    ' $& ',
  )
}

export function matchQuery(query: string): string {
  // Bind as a value AND quote each literal. FTS has its own query language.
  return query.trim().split(/\s+/u)
    .filter(term => /[\p{L}\p{N}]/u.test(term))
    .map(term => '"' + indexed(term).replaceAll('"', '""') + '"*')
    .join(' AND ')
}

export function excerpt(content: string, query: string): string {
  const lower = content.toLowerCase()
  let start = 0
  for (const term of query.toLowerCase().split(/\s+/u)) {
    const index = lower.indexOf(term)
    if (index >= 0) {
      start = Math.max(0, index - 60)
      break
    }
  }
  if (/[\udc00-\udfff]/.test(content.charAt(start))) start--
  let end = start + 180
  if (/[\ud800-\udbff]/.test(content.charAt(end - 1))) end++
  return (start ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : '')
}

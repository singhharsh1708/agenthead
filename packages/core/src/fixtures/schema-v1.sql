-- Frozen version 1 schema, before recovery logging.
CREATE TABLE evidence (
  -- This explicit rowid keeps FTS associations stable across VACUUM.
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN (
    'source', 'tool_output', 'test_result', 'doc', 'decision', 'error', 'inference'
  )),
  content TEXT,
  blob_hash TEXT,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  source_path TEXT,
  source_hash TEXT,
  extracted_at TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  provenance TEXT NOT NULL CHECK (provenance IN ('observed', 'inferred', 'executed')),
  produced_by TEXT NOT NULL,
  task_id TEXT NOT NULL,
  CHECK ((content IS NULL) <> (blob_hash IS NULL)),
  CHECK (kind != 'tool_output' OR blob_hash IS NOT NULL)
) STRICT;

CREATE INDEX evidence_source_path ON evidence(source_path) WHERE source_path IS NOT NULL;

-- put inserts searchable terms in the same transaction as the evidence.
-- A contentless index lets the archive own the original tool output.
CREATE VIRTUAL TABLE evidence_fts USING fts5(content, content='');
PRAGMA user_version = 1;

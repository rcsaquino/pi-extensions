import { DatabaseSync } from "node:sqlite";

export const APPLICATION_ID = 0x4d454d4f; // MEMO.

const CORE_SCHEMA = `
  CREATE TABLE memories (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    content TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    tag_text TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE VIRTUAL TABLE memories_fts USING fts5(
    content, tag_text, source, content='memories', content_rowid='rowid',
    tokenize='porter unicode61 remove_diacritics 2', prefix='2 3'
  );
  CREATE TRIGGER memories_insert AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, tag_text, source) VALUES(new.rowid, new.content, new.tag_text, new.source);
  END;
  CREATE TRIGGER memories_delete AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, tag_text, source)
      VALUES('delete', old.rowid, old.content, old.tag_text, old.source);
  END;
  CREATE TRIGGER memories_update AFTER UPDATE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, tag_text, source)
      VALUES('delete', old.rowid, old.content, old.tag_text, old.source);
    INSERT INTO memories_fts(rowid, content, tag_text, source) VALUES(new.rowid, new.content, new.tag_text, new.source);
  END;
  CREATE TABLE session_roots (path TEXT PRIMARY KEY) STRICT;
  CREATE INDEX memories_content ON memories(content);
  CREATE TABLE hot_memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 100),
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX hot_memories_position ON hot_memories(position, id);
  CREATE TABLE app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
`;

const PROFILE_SCHEMA = `
  CREATE TABLE profile_memories (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    content TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX profile_memories_position ON profile_memories(position, id);
  CREATE VIRTUAL TABLE profile_fts USING fts5(
    content, content='profile_memories', content_rowid='rowid',
    tokenize='porter unicode61 remove_diacritics 2', prefix='2 3'
  );
  CREATE TRIGGER profile_insert AFTER INSERT ON profile_memories BEGIN
    INSERT INTO profile_fts(rowid, content) VALUES(new.rowid, new.content);
  END;
  CREATE TRIGGER profile_delete AFTER DELETE ON profile_memories BEGIN
    INSERT INTO profile_fts(profile_fts, rowid, content) VALUES('delete', old.rowid, old.content);
  END;
  CREATE TRIGGER profile_update AFTER UPDATE ON profile_memories BEGIN
    INSERT INTO profile_fts(profile_fts, rowid, content) VALUES('delete', old.rowid, old.content);
    INSERT INTO profile_fts(rowid, content) VALUES(new.rowid, new.content);
  END;
`;

export const CURRENT_SCHEMA = `${CORE_SCHEMA}${PROFILE_SCHEMA}  PRAGMA user_version=4;\n`;

let current: string | undefined;
function fingerprint(db: DatabaseSync): string {
  return JSON.stringify(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name").all().map(row => ({
    ...row, sql: typeof row.sql === "string" ? row.sql.replace(/\s+/g, " ").trim() : row.sql,
  })));
}
function templateFingerprint(schema: string): string {
  // Build the signature from the schema this package actually creates. This
  // template is memory-only, never a fixture or mutation of the configured path.
  const template = new DatabaseSync(":memory:");
  try {
    template.exec(schema);
    return fingerprint(template);
  } finally { template.close(); }
}
function currentFingerprint(): string {
  return current ??= templateFingerprint(CURRENT_SCHEMA);
}
export function attestSchema(db: DatabaseSync): number {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  const application = Number(db.prepare("PRAGMA application_id").get()?.application_id);
  if (version > 4) throw new Error(`Database schema ${version} is newer than this pi-memoria version.`);
  if (application !== 0 && application !== APPLICATION_ID) throw new Error("Unrecognized database application.");
  if (version === 0 && application === 0 && db.prepare("SELECT COUNT(*) AS n FROM sqlite_master").get()?.n === 0) return 0;
  if (version === 4 && fingerprint(db) === currentFingerprint()) return 4;
  throw new Error("Unsupported or unrelated memoria database schema.");
}

import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MemoryDatabase } from "../src/database.ts";
import { temporary } from "./helpers.ts";

async function database(t: test.TestContext): Promise<MemoryDatabase> {
  const root = await temporary(t);
  const db = new MemoryDatabase(join(root, "memoria.sqlite"));
  t.after(() => db.close());
  return db;
}

test("profile facts fit exactly 3,000 rendered characters and never evict", async (t) => {
  const db = await database(t);
  for (let index = 0; index < 9; index++) db.profileAdd(`${index}`.padEnd(297, "p"));
  db.profileAdd("final".padEnd(298, "p"));
  const full = db.profileSnapshot();
  assert.equal(full.characters, 3_000);
  assert.equal(full.remaining, 0);
  assert.equal(full.entries.length, 10);
  assert.doesNotMatch(full.text, /p_[0-9a-f]|\[position=/u);

  assert.throws(() => db.profileAdd("x"), (error: unknown) => {
    const value = error as { code?: string; details?: Record<string, unknown> };
    assert.equal(value.code, "profile_capacity");
    assert.equal(value.details?.reason, "cannot_fit");
    assert.equal(value.details?.unchanged, true);
    assert.equal(value.details?.over_by, 4);
    return true;
  });
  assert.deepEqual(db.profileSnapshot().entries.map((entry) => entry.id), full.entries.map((entry) => entry.id));
  assert.equal(db.search("hot-archive").results.length, 0, "profile writes never archive");
});

test("profile enforces its 300-character per-entry cap on add and edit", async (t) => {
  const db = await database(t);
  assert.throws(() => db.profileAdd("y".repeat(301)), (error: unknown) => {
    const value = error as { code?: string; details?: Record<string, unknown> };
    assert.equal(value.code, "profile_capacity");
    assert.equal(value.details?.reason, "entry_too_large");
    return true;
  });
  const accepted = db.profileAdd("😀".repeat(150));
  assert.equal(accepted.memory.content.length, 300);
  assert.throws(() => db.profileEdit(accepted.memory.id, "z".repeat(301)), (error: unknown) => (error as { code?: string }).code === "profile_capacity");
  assert.equal(db.profileSnapshot().entries[0]?.content, "😀".repeat(150));
});

test("profile CRUD reuses duplicates, preserves order, and rejects stale revisions", async (t) => {
  const db = await database(t);
  const first = db.profileAdd("The user works night shifts.");
  const repeated = db.profileAdd("The user works night shifts.");
  assert.equal(repeated.created, false);
  assert.equal(repeated.memory.id, first.memory.id);
  const second = db.profileAdd("The user avoids nuts.");
  assert.equal(second.memory.position, 1);
  assert.throws(() => db.profileEdit(second.memory.id, first.memory.content), (error: unknown) => (error as { code?: string }).code === "duplicate_profile_content");
  assert.throws(() => db.profileEdit(first.memory.id, "Stale edit.", 99), (error: unknown) => (error as { code?: string }).code === "conflict");
  const edited = db.profileEdit(first.memory.id, "The user works rotating night shifts.", 1);
  assert.equal(edited.memory.revision, 2);
  assert.equal(edited.text, "- The user works rotating night shifts.\n- The user avoids nuts.");
  const removed = db.profileDelete(second.memory.id, 1);
  assert.equal(removed.deleted.id, second.memory.id);
  assert.equal(db.profileSnapshot().text, "- The user works rotating night shifts.");
});

test("combined search lists hot, then profile, then long-term with stable pagination", async (t) => {
  const db = await database(t);
  const hot = db.hotAdd("Shared rule", 10);
  const profile = db.profileAdd("Shared profile fact");
  const long = db.add({ content: "Shared long-term fact", tags: ["long"] }).memory;

  const all = db.search("shared");
  assert.deepEqual(all.results.map((row) => row.store), ["hot", "profile", "long_term"]);
  assert.deepEqual(all.results.map((row) => row.id), [hot.memory.id, profile.memory.id, long.id]);

  const seen: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = db.search("shared", "any", 1, offset);
    seen.push(...page.results.map((row) => row.id));
    offset = page.next_offset;
  }
  assert.deepEqual(seen, [hot.memory.id, profile.memory.id, long.id]);

  const tagged = db.search("shared", "any", 20, 0, { tags: ["long"] });
  assert.deepEqual(tagged.results.map((row) => row.id), [long.id]);
  assert.equal(db.search("profile").results[0]?.store, "profile");
});

test("a v3 store is refused without modification", async (t) => {
  const path = join(await temporary(t), "memoria.sqlite");
  let db = new MemoryDatabase(path);
  db.add({ content: "Unmigrated fact" });
  db.close();

  const raw = new DatabaseSync(path);
  raw.exec("DROP TABLE profile_fts; DROP TABLE profile_memories; PRAGMA user_version=3;");
  raw.close();

  assert.throws(() => new MemoryDatabase(path), (error: unknown) => (error as { code?: string }).code === "store_unavailable");

  const check = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), 3);
    assert.equal((check.prepare("SELECT COUNT(*) AS n FROM memories").get() as { n: number }).n, 1);
    assert.equal((check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='profile_memories'").get() as { n: number }).n, 0);
  } finally { check.close(); }
});

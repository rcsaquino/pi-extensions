import assert from "node:assert/strict";
import { mkdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { SessionSearch } from "../src/sessions.ts";
import { temporary } from "./helpers.ts";

function message(id: string, content: string, role = "user", timestamp = "2025-03-04T05:06:07.000Z") {
  return { type: "message", id, parentId: "parent", timestamp, message: { role, content } };
}

function chained(id: string, content: string, parentId: string | null, role = "user", timestamp = "2025-03-04T05:06:07.000Z") {
  return { type: "message", id, parentId, timestamp, message: { role, content } };
}

async function file(path: string, entries: unknown[]) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, entries.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join("\n") + "\n");
}

test("search includes every project, hidden and ignored files, old branches, and custom roots", async (t) => {
  const directory = await temporary(t);
  const roots = [join(directory, "sessions"), join(directory, "archive")];
  const path = join(roots[0]!, "--project-a--", "old.jsonl");
  await file(path, [
    { type: "session", version: 3, id: "session-a", cwd: "/a" },
    message("abandoned", "We chose SQLite for the ledger."),
    { type: "compaction", id: "summary", summary: "A summary with no target term.", firstKeptEntryId: "latest" },
    message("latest", "Current branch has other plans."),
  ]);
  await file(join(roots[0]!, ".hidden", "ignored.jsonl"), [message("hidden", "SQLite hidden preference")]);
  await writeFile(join(roots[0]!, ".gitignore"), "**/*.jsonl\n");
  await file(join(roots[0]!, "--project-b--", "other.jsonl"), [message("other", "SQLite other project", "assistant")]);
  await file(join(roots[1]!, "custom.jsonl"), [message("custom", "SQLite custom archive")]);
  const search = new SessionSearch(() => [...roots, join(roots[0]!, "--project-a--")]);
  const response = await search.search({ query: "sqlite" });
  assert.equal(response.results.length, 4);
  assert.equal(response.exhausted, true, JSON.stringify(response.warnings));
  assert.equal(response.roots.length, 2);
  const old = response.results.find((item) => item.entry_id === "abandoned")!;
  assert.equal(old.line, 2);
  assert.equal(old.parent_id, "parent");
  assert.equal(old.citation, `${path}:2`);
  const original = await search.read(old.path, old.line);
  assert.match(original.text, /We chose SQLite for the ledger\./u);
  assert.equal(original.timestamp, "2025-03-04T05:06:07.000Z");
});

test("literal search decodes Unicode, newlines, quotes, backslashes and optional escaped slashes", async (t) => {
  const root = await temporary(t);
  const entry = JSON.stringify(message("escaped", 'Café 🚀 path a/b and C:\\temp said "hello"\nnext line'))
    .replace("Café", "Caf\\u00e9").replace("🚀", "\\ud83d\\ude80").replace("a/b", "a\\/b");
  await file(join(root, "escaped.jsonl"), [entry]);
  const search = new SessionSearch(() => [root]);
  for (const query of ["CAFÉ", "🚀", "a/b", "C:\\temp", '"hello"\nnext', "next line"]) {
    const page = await search.search({ query });
    assert.equal(page.results.length, 1, query);
    assert.equal(page.exhausted, true, JSON.stringify(page.warnings));
  }
  assert.equal((await search.search({ query: "café missing", mode: "any" })).results.length, 1);
  assert.equal((await search.search({ query: "café missing", mode: "all" })).results.length, 0);
});

test("session pagination can enumerate every entry without silent clipping", async (t) => {
  const root = await temporary(t);
  await file(join(root, "a.jsonl"), Array.from({ length: 37 }, (_, i) => message(`a${i}`, `needle ${i}`)));
  await file(join(root, "b.jsonl"), Array.from({ length: 39 }, (_, i) => message(`b${i}`, `needle ${i}`)));
  const search = new SessionSearch(() => [root]);
  const seen: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await search.search({ query: "needle", limit: 6, offset });
    seen.push(...page.results.map((item) => item.entry_id!));
    offset = page.next_offset;
    assert.equal(page.exhausted, offset === null, JSON.stringify(page.warnings));
  }
  assert.equal(seen.length, 76);
  assert.equal(new Set(seen).size, 76);
  assert.equal((await search.search({ query: "", offset: 75 })).results.length, 1);
});

test("role/date filters bound whole local days and stay exclusive at the upper end", async (t) => {
  const root = await temporary(t);
  await file(join(root, "dates.jsonl"), [
    message("a", "deadline", "user", "2025-03-03T23:59:59Z"),
    message("b", "deadline", "user", "2025-03-04T01:00:00Z"),
    message("c", "deadline", "assistant", "2025-03-04T01:00:00Z"),
    message("d", "deadline", "user", "2025-03-05T00:00:00Z"),
  ]);
  // Asia/Manila is UTC+8: a and b fall on 4 March locally, d on 5 March.
  const search = new SessionSearch(() => [root], undefined, undefined, "Asia/Manila");
  const page = await search.search({ query: "deadline", role: "user", after: "2025-03-04", before: "2025-03-05" });
  assert.deepEqual(page.results.map((item) => item.entry_id), ["a", "b"]);
  await assert.rejects(search.search({ after: "yesterday" }), /ISO/u);
  await assert.rejects(search.search({ after: "2025-02-31" }), /ISO/u);
});

test("Unicode simple case folding, structured numeric values and keys remain searchable", async (t) => {
  const root = await temporary(t);
  await file(join(root, "structured.jsonl"), [
    message("fold", "ſpecial Kelvin"),
    { type: "message", id: "args", message: { role: "assistant", content: [{ type: "toolCall", name: "build", arguments: { uniqueKey: 123456789, enabled: true, textSignature: "a real argument" } }] } },
  ]);
  const search = new SessionSearch(() => [root]);
  for (const query of ["special", "kelvin", "uniqueKey", "123456789", "true", "a real argument"]) {
    assert.equal((await search.search({ query })).results.length, 1, query);
  }
  assert.equal((await search.search({ query: "   ", mode: "any" })).results.length, 2);
});

test("long entries remain fully readable and citations cannot read outside session roots", async (t) => {
  const root = await temporary(t);
  const content = "📖".repeat(10_000) + " final decision";
  const path = join(root, "long.jsonl");
  await file(path, [message("long", content)]);
  const search = new SessionSearch(() => [root]);
  const page = await search.search({ query: "final decision" });
  assert.equal(page.results[0]?.text_clipped, true);
  let offset: number | null = 0;
  let full = "";
  while (offset !== null) {
    const part = await search.read(path, 1, offset);
    full += part.text;
    offset = part.next_text_offset;
  }
  assert.ok(full.includes(content));
  await assert.rejects(search.read(path, 2), /no line 2/u);
  const outside = join(await temporary(t), "outside.jsonl");
  await file(outside, [message("no", "not inside root")]);
  await assert.rejects(search.read(outside), /inside a configured/u);
});

test("read windows collect consecutive entries forward, backward, and around", async (t) => {
  const root = await temporary(t);
  const path = join(root, "window.jsonl");
  await file(path, [
    { type: "session", version: 3, id: "session-1", cwd: "/work" },
    chained("a", "alpha", "session-1"),
    chained("b", "bravo", "a"),
    chained("c", "charlie", "b"),
    chained("d", "delta", "c"),
    chained("e", "echo", "d"),
  ]);
  const search = new SessionSearch(() => [root]);

  const forward = await search.readWindow(path, 2, { limit: 3 });
  assert.deepEqual(forward.entries.map((item) => item.entry_id), ["a", "b", "c"]);
  assert.equal(forward.from_line, 2);
  assert.equal(forward.to_line, 4);
  assert.equal(forward.next_line, 5);
  assert.equal(forward.previous_line, 1);
  assert.equal(forward.branch_break, false);
  assert.equal(forward.entries[0]!.citation, `${path}:2`);

  const backward = await search.readWindow(path, 5, { limit: 3, direction: "backward" });
  assert.deepEqual(backward.entries.map((item) => item.entry_id), ["b", "c", "d"]);
  assert.equal(backward.from_line, 3);
  assert.equal(backward.to_line, 5);
  assert.equal(backward.previous_line, 2);
  assert.equal(backward.next_line, 6);

  const around = await search.readWindow(path, 4, { limit: 5, direction: "around" });
  assert.deepEqual(around.entries.map((item) => item.entry_id), ["a", "b", "c", "d", "e"]);
  assert.equal(around.from_line, 2);
  assert.equal(around.to_line, 6);
  assert.equal(around.previous_line, 1);
});

test("read windows stop at a branch break and clip long entries", async (t) => {
  const root = await temporary(t);
  const branch = join(root, "branch.jsonl");
  await file(branch, [
    chained("a", "alpha", null),
    chained("b", "bravo", "a"),
    chained("c", "charlie", "other-branch"),
    chained("d", "delta", "c"),
  ]);
  const search = new SessionSearch(() => [root]);
  const window = await search.readWindow(branch, 1, { limit: 10 });
  assert.deepEqual(window.entries.map((item) => item.entry_id), ["a", "b"]);
  assert.equal(window.branch_break, true);
  assert.equal(window.next_line, 3);

  const long = join(root, "long-window.jsonl");
  await file(long, [chained("long", "x".repeat(2_000), null)]);
  const clipped = await search.readWindow(long, 1, { limit: 1 });
  assert.equal(clipped.entries[0]!.text_clipped, true);
  assert.ok(clipped.entries[0]!.text.length <= 801);
  assert.ok(clipped.entries[0]!.full_characters > 2_000);
});

test("read windows keep the branch segment containing the requested line", async (t) => {
  const root = await temporary(t);
  const path = join(root, "branch-target.jsonl");
  await file(path, [
    chained("z", "zero", null),
    chained("a", "alpha", "z"),
    chained("b", "bravo", "z"),
    chained("c", "charlie", "b"),
    chained("d", "delta", "c"),
    chained("e", "echo", "other"),
  ]);
  const search = new SessionSearch(() => [root]);

  const backward = await search.readWindow(path, 4, { limit: 4, direction: "backward" });
  assert.deepEqual(backward.entries.map((item) => item.entry_id), ["b", "c"]);
  assert.equal(backward.from_line, 3);
  assert.equal(backward.to_line, 4);
  assert.equal(backward.previous_line, 2);
  assert.equal(backward.next_line, 5);
  assert.equal(backward.branch_break, false);

  const targetAtBreak = await search.readWindow(path, 3, { limit: 3, direction: "backward" });
  assert.deepEqual(targetAtBreak.entries.map((item) => item.entry_id), ["b"]);
  assert.equal(targetAtBreak.from_line, 3);
  assert.equal(targetAtBreak.to_line, 3);

  const around = await search.readWindow(path, 4, { limit: 5, direction: "around" });
  assert.deepEqual(around.entries.map((item) => item.entry_id), ["b", "c", "d"]);
  assert.equal(around.from_line, 3);
  assert.equal(around.to_line, 5);
  assert.equal(around.previous_line, 2);
  assert.equal(around.branch_break, true);
  assert.equal(around.next_line, 6);
});

test("session list derives metadata, filters, sorts, and counts on request", async (t) => {
  const root = await temporary(t);
  const older = join(root, "2025-03-04T01-00-00-000Z_old-session.jsonl");
  const newer = join(root, "2025-03-05T01-00-00-000Z_new-session.jsonl");
  const plain = join(root, "plain.jsonl");
  await file(older, [
    { type: "session", version: 3, id: "old-session", cwd: "/work/alpha" },
    chained("a", "alpha question", null, "user", "2025-03-04T01:00:00Z"),
    chained("b", "alpha answer", "a", "assistant", "2025-03-04T01:01:00Z"),
  ]);
  await file(newer, [
    { type: "session", version: 3, id: "new-session", cwd: "/work/beta" },
    chained("c", "beta question", null, "user", "2025-03-05T01:00:00Z"),
  ]);
  await file(plain, [chained("d", "plain question", null)]);
  await utimes(plain, new Date("2025-03-03T00:00:00Z"), new Date("2025-03-03T00:00:00Z"));

  const search = new SessionSearch(() => [root], undefined, undefined, "Asia/Manila");
  const page = await search.list({});
  assert.deepEqual(page.sessions.map((item) => item.session_id), ["new-session", "old-session", null]);
  assert.equal(page.sessions[0]!.first_user, "beta question");
  assert.equal(page.sessions[0]!.cwd, "/work/beta");
  assert.equal(page.sessions[0]!.last_at, "2025-03-05T01:00:00Z");
  assert.equal(page.sessions[0]!.bytes > 0, true);
  assert.equal(page.sessions[1]!.project, "/work/alpha");

  const filtered = await search.list({ project: "alpha" });
  assert.deepEqual(filtered.sessions.map((item) => item.session_id), ["old-session"]);
  const dated = await search.list({ after: "2025-03-05", before: "2025-03-06" });
  assert.deepEqual(dated.sessions.map((item) => item.session_id), ["new-session"]);

  const first = await search.list({ limit: 1 });
  assert.equal(first.next_offset, 1);
  const second = await search.list({ limit: 1, offset: 1 });
  assert.equal(second.sessions[0]!.session_id, "old-session");

  const stats = await search.list({ stats: true });
  assert.equal(stats.sessions[0]!.entries, 2);
  assert.equal(stats.sessions[0]!.user_messages, 1);
  assert.equal(stats.sessions[1]!.entries, 3);
  assert.equal(stats.sessions[2]!.entries, 1);
});

test("session list never traverses symlinks or lists files outside a root", async (t) => {
  const root = await temporary(t);
  const outside = await temporary(t);
  await file(join(outside, "secret.jsonl"), [chained("secret", "secret", null)]);
  await symlink(outside, join(root, "linked-directory"));
  await symlink(join(outside, "secret.jsonl"), join(root, "linked.jsonl"));
  const page = await new SessionSearch(() => [root]).list();
  assert.equal(page.sessions.length, 0);
  assert.equal(page.exhausted, true, JSON.stringify(page.warnings));
});

test("in-root symlinks cannot expose session files outside a configured root", async (t) => {
  const root = await temporary(t);
  const outside = await temporary(t);
  const secret = join(outside, "secret.jsonl");
  await file(secret, [message("secret", "escalation phrase outside the root")]);
  await symlink(secret, join(root, "linked.jsonl"));
  await symlink(outside, join(root, "linked-directory"));
  const search = new SessionSearch(() => [root]);
  const page = await search.search({ query: "escalation phrase" });
  assert.equal(page.results.length, 0);
  await assert.rejects(search.read(join(root, "linked.jsonl")), /inside a configured/u);
});

test("session search never asks ripgrep to follow symlinks", async (t) => {
  const root = await temporary(t);
  const argsFile = join(root, "args.json");
  const executable = join(root, "fake-rg");
  await writeFile(executable, `#!${process.execPath}\nconst fs = require("node:fs");fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o700 });
  await new SessionSearch(() => [root], executable).search({ query: "x" });
  const args = JSON.parse(await readFile(argsFile, "utf8")) as string[];
  assert.ok(!args.includes("--follow"), "rg must not traverse symlinks before containment filtering");
  assert.ok(args.some((value) => value.endsWith(".jsonl") && value === "*.jsonl"));
});

test("a session file that disappears during canonicalization is skipped with a warning", async (t) => {
  const root = await temporary(t);
  const missing = join(root, "rotated-away.jsonl");
  const executable = join(root, "fake-rg");
  const record = { type: "match", data: { path: { text: missing }, lines: { text: "needle\n" }, line_number: 1 } };
  await writeFile(executable, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(record))} + "\\n");\n`, { mode: 0o700 });
  const page = await new SessionSearch(() => [root], executable).search({ query: "needle" });
  assert.equal(page.results.length, 0);
  assert.equal(page.exhausted, false);
  assert.ok(page.warnings.some((warning) => warning.includes("disappeared or could not be resolved")));
});

test("missing roots, malformed entries and rg failures are explicit, never clean no-match results", async (t) => {
  const root = await temporary(t);
  await file(join(root, "partial.jsonl"), ['{"type":"message","broken":"needle"', message("good", "needle")]);
  const search = new SessionSearch(() => [root, join(root, "missing")]);
  const page = await search.search({ query: "needle" });
  assert.equal(page.results.length, 2);
  assert.equal(page.exhausted, false);
  assert.ok(page.warnings.some((value) => value.includes("malformed")));
  assert.ok(page.warnings.some((value) => value.includes("Cannot search")));
  await assert.rejects(new SessionSearch(() => [root], join(root, "missing-rg")).search({ query: "needle" }), /Install rg/u);
});

test("session search cancels child processes and reports timeouts", async (t) => {
  const root = await temporary(t);
  const executable = join(root, "slow-rg");
  await writeFile(executable, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o700 });
  const search = new SessionSearch(() => [root], executable);
  const page = await search.search({ query: "x", timeout_ms: 300 });
  assert.equal(page.exhausted, false);
  assert.ok(page.warnings.some((value) => value.includes("timed out")));
  const controller = new AbortController();
  const work = search.search({ query: "x" }, controller.signal);
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(work, /abort/iu);
});

test("a search killed mid-record at timeout reports the timeout instead of throwing", async (t) => {
  const root = await temporary(t);
  const executable = join(root, "cutoff-rg");
  await writeFile(executable, `#!${process.execPath}\nprocess.stdout.write('{"type":"match","data":{');\nsetInterval(() => {}, 1000);\n`, { mode: 0o700 });
  const page = await new SessionSearch(() => [root], executable).search({ query: "x", timeout_ms: 300 });
  assert.equal(page.exhausted, false);
  assert.ok(page.warnings.some((value) => value.includes("timed out")));
});

test("in-root symlinked archives are searchable, deduplicated, and readable through their scoped path", async (t) => {
  const root = await temporary(t);
  const archive = join(root, "real-archive");
  await file(join(archive, "old.jsonl"), [message("linked", "archived needle " + "x".repeat(8_000))]);
  await symlink(archive, join(root, "archive"), "dir");
  await symlink(archive, join(root, "duplicate"), "dir");
  const search = new SessionSearch(() => [root]);
  const page = await search.search({ query: "archived needle" });
  assert.equal(page.results.length, 1);
  const first = await search.read(page.results[0]!.path, 1);
  assert.ok(first.next_text_offset);
  const second = await search.read(first.path, 1, first.next_text_offset!);
  assert.equal(second.next_text_offset, null);
});

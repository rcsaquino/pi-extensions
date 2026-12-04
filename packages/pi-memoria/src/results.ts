import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import type { Memory, SearchMode, SearchRow } from "./database.ts";
import { ExpectedError } from "./errors.ts";
import type { HotMemory, HotSnapshot } from "./hot-memory.ts";
import type { ProfileMemory, ProfileSnapshot } from "./profile-memory.ts";
import { RESULT_BYTES } from "./text.ts";
import { formatTimestamp } from "./timestamps.ts";

export interface HotWriteResult extends HotSnapshot {
  cap: number;
  store: "hot";
  memory: HotMemory;
  created?: boolean;
  note?: string;
  ignored_fields?: string[];
  warnings?: string[];
}

export interface HotDeleteResult extends HotSnapshot {
  cap: number;
  store: "hot";
  deleted: HotMemory;
}

export interface ProfileWriteResult extends ProfileSnapshot {
  cap: number;
  store: "profile";
  memory: ProfileMemory;
  created?: boolean;
  note?: string;
  ignored_fields?: string[];
  warnings?: string[];
}

export interface ProfileDeleteSummary extends ProfileSnapshot {
  cap: number;
  store: "profile";
  deleted: ProfileMemory;
}

export interface LongTermWriteResult {
  store: "long_term";
  memory: Memory;
  created?: boolean;
  note?: string;
}

export interface LongTermDeleteResult { store: "long_term"; deleted: Memory }

export interface SearchDetails {
  mode: SearchMode | "browse";
  query: string;
  tags: string[];
  results: SearchRow[];
  next_offset: number | null;
  elapsed_ms: number;
  hint: string;
}

export type MemoryReadDetails =
  | (Memory & { store: "long_term"; next_text_offset: number | null; total_characters: number })
  | (HotMemory & { store: "hot"; next_text_offset: number | null; total_characters: number })
  | (ProfileMemory & { store: "profile"; next_text_offset: number | null; total_characters: number });

export interface SessionHit {
  entry_type: string;
  entry_id: string | null;
  parent_id: string | null;
  role: string | null;
  timestamp: string | null;
  text: string;
  text_clipped?: boolean;
  path: string;
  line: number;
  citation: string;
}

export interface SessionSearchDetails {
  results: SessionHit[];
  next_offset: number | null;
  exhausted: boolean;
  roots: string[];
  warnings: string[];
  candidate_entries: number;
  elapsed_ms: number;
  hint: string;
}

export type SessionDirection = "forward" | "backward" | "around";

export interface SessionWindowEntry {
  entry_type: string;
  entry_id: string | null;
  parent_id: string | null;
  role: string | null;
  timestamp: string | null;
  text: string;
  text_clipped: boolean;
  full_characters: number;
  line: number;
  citation: string;
}

export interface SessionWindowDetails {
  path: string;
  citation: string;
  from_line: number;
  to_line: number;
  entries: SessionWindowEntry[];
  next_line: number | null;
  previous_line: number | null;
  branch_break: boolean;
  warnings?: string[];
  hint: string;
}

export interface SessionListItem {
  path: string;
  citation: string;
  session_id: string | null;
  project: string;
  started_at: string;
  last_at: string | null;
  cwd: string | null;
  bytes: number;
  first_user: string | null;
  entries?: number;
  user_messages?: number;
}

export interface SessionListDetails {
  sessions: SessionListItem[];
  next_offset: number | null;
  exhausted: boolean;
  roots: string[];
  warnings: string[];
  elapsed_ms: number;
  hint: string;
}

const SPILL_PREFIX = "pi-memoria-result-";
const SPILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SPILL_MAX_COUNT = 100;
const SPILL_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
let lastSpillPrune = 0;

/** Keep private response spills bounded: at most 100 directories, none older than 24 hours. */
export async function pruneSpillFiles(base: string = tmpdir(), now = Date.now()): Promise<number> {
  let entries;
  try { entries = await readdir(base, { withFileTypes: true }); } catch { return 0; }
  const spills: { path: string; modified: number }[] = [];
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(SPILL_PREFIX)) continue;
    const path = join(base, entry.name);
    try {
      const info = await stat(path);
      // Never remove another user's same-prefix directory on a shared /tmp.
      if (info.isDirectory() && (uid === undefined || info.uid === uid)) spills.push({ path, modified: info.mtimeMs });
    } catch { /* another process may have removed it */ }
  }
  spills.sort((left, right) => right.modified - left.modified);
  let removed = 0;
  for (const [index, spill] of spills.entries()) {
    if (index < SPILL_MAX_COUNT && now - spill.modified <= SPILL_MAX_AGE_MS) continue;
    try { await rm(spill.path, { recursive: true, force: true }); removed++; } catch { /* best effort */ }
  }
  return removed;
}

export interface SessionReadDetails {
  entry_type: string;
  entry_id: string | null;
  parent_id: string | null;
  role: string | null;
  timestamp: string | null;
  text: string;
  next_text_offset: number | null;
  total_characters: number;
  path: string;
  line: number;
  citation: string;
  next_line: number;
  hint: string;
  warnings?: string[];
}

/** Drop a UTF-8 prefix without splitting a multibyte sequence or surrogate pair. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const encoded = Buffer.from(text, "utf8");
  let end = Math.min(maxBytes, encoded.length);
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end--;
  return encoded.subarray(0, end).toString("utf8");
}

/** Bound model-facing text to RESULT_BYTES, spilling the complete structured payload to a private file. */
async function capped(text: string, details: unknown, purpose: string): Promise<string> {
  if (Buffer.byteLength(text) <= RESULT_BYTES) return text;
  const serialized = JSON.stringify(details, null, 2);
  let notice: string;
  try {
    const now = Date.now();
    if (now - lastSpillPrune > SPILL_PRUNE_INTERVAL_MS) {
      lastSpillPrune = now;
      await pruneSpillFiles(tmpdir(), now).catch(() => 0);
    }
    const directory = await mkdtemp(join(tmpdir(), SPILL_PREFIX));
    const path = join(directory, "result.json");
    await withFileMutationQueue(path, () => writeFile(path, serialized, { mode: 0o600 }));
    notice = `\n\n[Response clipped to the ${RESULT_BYTES}-byte model-facing budget. ${purpose} (${Buffer.byteLength(serialized)} bytes) is at ${path}. Follow next_offset/next_text_offset or archived IDs in that file to retrieve the rest.]`;
  } catch (error) {
    notice = `\n\n[Response clipped and the complete details could not be saved: ${(error as Error).message}. Use narrower queries and pagination to retrieve the remainder.]`;
  }
  const budget = RESULT_BYTES - Buffer.byteLength(notice) - 1;
  return `${truncateUtf8(text, Math.max(0, budget))}${notice}`;
}

export async function reply(details: unknown, text: string) {
  return { content: [{ type: "text" as const, text: await capped(text, details, "Complete structured result") }], details };
}

/**
 * Boundary renderer for expected errors. Unexpected errors and aborts are
 * rethrown unchanged so Pi still reports their real identity.
 */
export async function toolError(error: unknown): Promise<never> {
  if (!(error instanceof ExpectedError)) throw error;
  const details = { code: error.code, message: error.message, ...error.details };
  const heading = `memoria error [${error.code}]: ${error.message}`;
  const body = Object.keys(error.details).length ? `${heading}\n${JSON.stringify(details, null, 2)}` : heading;
  throw new Error(await capped(body, details, "Complete error details"), { cause: error });
}

function tagList(tags: string[]): string {
  return tags.length ? tags.join(", ") : "(none)";
}

export function renderHotWrite(operation: string, details: HotWriteResult): string {
  const lines = [
    `${operation}: hot${details.created === undefined ? "" : `; created=${details.created}`}`,
    `id=${details.memory.id} priority=${details.memory.priority}`,
    `content: ${details.memory.content}`,
    `budget: ${details.characters}/${details.cap} characters used; ${details.remaining} remaining`,
  ];
  if (details.archived.length) {
    lines.push(`archived: ${details.archived.map((entry) => entry.id).join(", ")}; saved in long-term SQLite with tag hot-archive; retrieve with memoria_search query "hot-archive" or by the archived source IDs.`);
  }
  if (details.ignored_fields?.length) lines.push(`ignored_fields: ${details.ignored_fields.join(", ")} (hot memory stores content and priority only)`);
  for (const warning of details.warnings ?? []) lines.push(`warning: ${warning}`);
  if (details.note) lines.push(`note: ${details.note}`);
  return lines.join("\n");
}

export function renderHotDelete(details: HotDeleteResult): string {
  return [
    "memoria_delete: hot",
    `id=${details.deleted.id} priority=${details.deleted.priority}`,
    `content: ${details.deleted.content}`,
    `budget: ${details.characters}/${details.cap} characters used; ${details.remaining} remaining`,
    "note: Explicit deletion does not archive the entry and does not erase original sessions.",
  ].join("\n");
}

export function renderProfileWrite(operation: string, details: ProfileWriteResult): string {
  const lines = [
    `${operation}: profile${details.created === undefined ? "" : `; created=${details.created}`}`,
    `id=${details.memory.id} revision=${details.memory.revision}`,
    `content: ${details.memory.content}`,
    `budget: ${details.characters}/${details.cap} characters used; ${details.remaining} remaining`,
  ];
  if (details.ignored_fields?.length) lines.push(`ignored_fields: ${details.ignored_fields.join(", ")} (profile memory stores content only)`);
  for (const warning of details.warnings ?? []) lines.push(`warning: ${warning}`);
  if (details.note) lines.push(`note: ${details.note}`);
  return lines.join("\n");
}

export function renderProfileDelete(details: ProfileDeleteSummary): string {
  return [
    "memoria_delete: profile",
    `id=${details.deleted.id} revision=${details.deleted.revision}`,
    `content: ${details.deleted.content}`,
    `budget: ${details.characters}/${details.cap} characters used; ${details.remaining} remaining`,
    "note: Explicit deletion does not erase original sessions or earlier backups.",
  ].join("\n");
}

export function renderLongTermWrite(operation: string, details: LongTermWriteResult): string {
  const lines = [
    `${operation}: long_term${details.created === undefined ? "" : `; created=${details.created}`}`,
    `id=${details.memory.id} revision=${details.memory.revision}`,
    `content: ${details.memory.content}`,
    `tags: ${tagList(details.memory.tags)}`,
    `source: ${details.memory.source || "(none)"}`,
    `timestamps: created=${formatTimestamp(details.memory.created_at)}; updated=${formatTimestamp(details.memory.updated_at)}`,
  ];
  if (details.note) lines.push(`note: ${details.note}`);
  return lines.join("\n");
}

export function renderLongTermDelete(details: LongTermDeleteResult): string {
  const item = details.deleted;
  return [
    "memoria_delete: long_term",
    `id=${item.id} revision=${item.revision}`,
    `content: ${item.content}`,
    `tags: ${tagList(item.tags)}`,
    `source: ${item.source || "(none)"}`,
    `timestamps: created=${formatTimestamp(item.created_at)}; updated=${formatTimestamp(item.updated_at)}`,
    "note: Explicit deletion does not erase original sessions or earlier backups.",
  ].join("\n");
}

export function renderSearch(details: SearchDetails): string {
  const lines = [
    `memoria_search:${details.query ? ` query=${JSON.stringify(details.query)}` : ""} ${details.results.length} result(s); mode=${details.mode}; next_offset=${details.next_offset ?? "null"}`,
  ];
  if (details.tags.length) lines.push(`required tags (exact, case-sensitive): ${details.tags.join(", ")}`);
  for (const row of details.results) {
    if (row.store === "hot") {
      lines.push(
        `[${row.id}] store=hot; priority=${row.priority}; revision=${row.revision}`,
        `${row.content}${row.content_clipped ? " …" : ""}`,
        `source: hot memory; created ${formatTimestamp(row.created_at)}; updated ${formatTimestamp(row.updated_at)}`,
      );
    } else if (row.store === "profile") {
      lines.push(
        `[${row.id}] store=profile; revision=${row.revision}`,
        `${row.content}${row.content_clipped ? " …" : ""}`,
        `source: profile memory; created ${formatTimestamp(row.created_at)}; updated ${formatTimestamp(row.updated_at)}`,
      );
    } else {
      lines.push(
        `[${row.id}] store=long_term; revision=${row.revision}; tags=[${row.tags.join(", ")}]`,
        `${row.content}${row.content_clipped ? " …" : ""}`,
        `source: ${row.source || "(none)"}; created ${formatTimestamp(row.created_at)}; updated ${formatTimestamp(row.updated_at)}`,
      );
    }
  }
  if (!details.results.length) lines.push("No results on this page. Follow the hint before concluding that nothing is stored.");
  lines.push(`hint: ${details.hint}`);
  return lines.join("\n");
}

export function renderMemoryRead(details: MemoryReadDetails): string {
  if (details.store === "hot") {
    return [
      `memoria_search: id=${details.id}; store=hot; priority=${details.priority}; revision=${details.revision}`,
      `timestamps: created=${formatTimestamp(details.created_at)}; updated=${formatTimestamp(details.updated_at)}`,
      `content (characters ${details.content.length} of ${details.total_characters}):`,
      details.content,
      `next_text_offset=${details.next_text_offset ?? "null"}`,
    ].join("\n");
  }
  if (details.store === "profile") {
    return [
      `memoria_search: id=${details.id}; store=profile; revision=${details.revision}`,
      `timestamps: created=${formatTimestamp(details.created_at)}; updated=${formatTimestamp(details.updated_at)}`,
      `content (characters ${details.content.length} of ${details.total_characters}):`,
      details.content,
      `next_text_offset=${details.next_text_offset ?? "null"}`,
    ].join("\n");
  }
  return [
    `memoria_search: id=${details.id}; store=long_term; revision=${details.revision}`,
    `tags: ${tagList(details.tags)}; source: ${details.source || "(none)"}`,
    `timestamps: created=${formatTimestamp(details.created_at)}; updated=${formatTimestamp(details.updated_at)}`,
    `content (characters ${details.content.length} of ${details.total_characters}):`,
    details.content,
    `next_text_offset=${details.next_text_offset ?? "null"}`,
  ].join("\n");
}

export function renderSessionSearch(details: SessionSearchDetails): string {
  const lines = [
    `memoria_sessions: ${details.results.length} result(s); next_offset=${details.next_offset ?? "null"}; exhausted=${details.exhausted}; candidate_entries=${details.candidate_entries}`,
    `roots (${details.roots.length}): ${details.roots.join(", ") || "(none)"}`,
  ];
  for (const warning of details.warnings) lines.push(`warning: ${warning}`);
  for (const hit of details.results) {
    const ids = [hit.entry_id ? `entry=${hit.entry_id}` : undefined, hit.parent_id ? `parent=${hit.parent_id}` : undefined].filter(Boolean).join("; ");
    lines.push(
      `[${hit.entry_type}${hit.role ? `/${hit.role}` : ""}] ${hit.citation}${ids ? `; ${ids}` : ""}${hit.timestamp ? `; time=${formatTimestamp(hit.timestamp)}` : ""}${hit.text_clipped ? "; preview clipped" : ""}`,
      hit.text,
    );
  }
  if (!details.results.length) lines.push("No results on this page. An incomplete search is not proof of absence; check warnings and follow the hint.");
  lines.push(`hint: ${details.hint}`);
  return lines.join("\n");
}

export function renderSessionRead(details: SessionReadDetails): string {
  const lines = [
    `memoria_sessions: read ${details.citation}; type=${details.entry_type}; role=${details.role ?? "(none)"}; entry_id=${details.entry_id ?? "(none)"}; parent_id=${details.parent_id ?? "(none)"}; timestamp=${details.timestamp ? formatTimestamp(details.timestamp) : "(none)"}`,
  ];
  for (const warning of details.warnings ?? []) lines.push(`warning: ${warning}`);
  lines.push(
    `text (characters ${details.text.length} of ${details.total_characters}):`,
    details.text,
    `next_text_offset=${details.next_text_offset ?? "null"}; next_line=${details.next_line}`,
    `hint: ${details.hint}`,
  );
  return lines.join("\n");
}

export function renderSessionWindow(details: SessionWindowDetails): string {
  const lines = [
    `memoria_sessions: read lines ${details.from_line}-${details.to_line} (${details.entries.length} entries); branch=${details.branch_break ? "break" : "linear"}; previous_line=${details.previous_line ?? "null"}; next_line=${details.next_line ?? "null"}`,
  ];
  for (const warning of details.warnings ?? []) lines.push(`warning: ${warning}`);
  for (const entry of details.entries) {
    const ids = [entry.entry_id ? `entry=${entry.entry_id}` : undefined, entry.parent_id ? `parent=${entry.parent_id}` : undefined].filter(Boolean).join("; ");
    lines.push(
      `[${entry.line}] ${entry.entry_type}${entry.role ? `/${entry.role}` : ""} ${entry.citation}${ids ? `; ${ids}` : ""}${entry.timestamp ? `; time=${formatTimestamp(entry.timestamp)}` : ""}${entry.text_clipped ? `; clipped (${entry.full_characters} characters)` : ""}`,
      entry.text,
    );
  }
  lines.push(`hint: ${details.hint}`);
  return lines.join("\n");
}

export function renderSessionList(details: SessionListDetails): string {
  const lines = [
    `memoria_sessions: list ${details.sessions.length} session(s); next_offset=${details.next_offset ?? "null"}; exhausted=${details.exhausted}`,
    `roots (${details.roots.length}): ${details.roots.join(", ") || "(none)"}`,
  ];
  for (const warning of details.warnings) lines.push(`warning: ${warning}`);
  for (const session of details.sessions) {
    const last = session.last_at ? ` .. ${formatTimestamp(session.last_at)}` : "";
    const counts = session.entries === undefined ? "" : `; entries=${session.entries}; user_messages=${session.user_messages ?? 0}`;
    lines.push(
      `${formatTimestamp(session.started_at)}${last}; project=${session.project}; session=${session.session_id ?? "(unnamed)"}; bytes=${session.bytes}${counts}`,
      `  first: ${session.first_user ?? "(none)"}`,
      `  path: ${session.citation}`,
    );
  }
  if (!details.sessions.length) lines.push("No sessions on this page. Check the filters, warnings, and roots before concluding that nothing exists.");
  lines.push(`hint: ${details.hint}`);
  return lines.join("\n");
}

<!-- prettier-ignore -->
<div align="center">

# pi-memoria

**Global memory for [Pi](https://github.com/earendil-works/pi): startup rules in SQLite, durable facts in SQLite FTS5, and cited search across every past conversation.**

[![Node.js >= 22.19](https://img.shields.io/badge/Node.js-%3E%3D22.19-3c873a?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![MIT license](https://img.shields.io/badge/license-MIT-yellow?style=flat-square)](LICENSE)

[How it works](#how-it-works) • [Installation](#installation) • [Hot memory](#hot-memory) • [Profile memory](#profile-memory) • [Tools](#tools) • [Configuration](#configuration) • [Performance](#performance) • [Support](#support-and-contact)

</div>

pi-memoria gives Pi one memory shared across every project: instructions that must apply from the first message go in a capped hot-rules table, durable facts about the user go in a capped profile table, everything else lives in SQLite with FTS5, and past conversations stay searchable through ripgrep. Five tools, local storage only. No embeddings, no network calls, no background model work.

## Requirements

- **Node.js 22.19+** (uses `node:sqlite`; earlier baselines 22.19/24.20 are historical, and the maintained offline suite uses 26.12.0).
- A Node-based **Pi** host at **`>=1.6.0 <2`**. The pinned development baseline is Pi 1.6.0, which the maintained offline suite uses. Standalone/Bun builds are not validated with `node:sqlite`.
- **ripgrep (`rg`)**, either on PATH or in Pi's managed `<agent-dir>/bin/` directory, for session search.

## Installation

```sh
pi install npm:pi-memoria
```

This installs the current public npm release. The source version is recorded in `package.json`; unpublished checkout changes require a local install. This package works with no other package from this repository installed.

Activate with `/reload` in an idle session when intended, or a separately approved restart. To uninstall, run `pi remove npm:pi-memoria`; stored memory remains until you delete its directory.

<details>
<summary><strong>Install from a local checkout</strong></summary>

From the monorepo root:

```sh
npm --prefix packages/pi-memoria install --ignore-scripts --legacy-peer-deps --workspaces=false
pi install /absolute/path/to/pi-extensions/packages/pi-memoria
```

Keep the checkout in place: a local install references it directly. To try it without installing:

```sh
pi -e /absolute/path/to/pi-extensions/packages/pi-memoria/index.ts
```

</details>

## How it works

| Store | What belongs there | How it is retrieved |
|---|---|---|
| SQLite hot table | Instructions that must apply before any retrieval cue appears | Injected before every user prompt and stored in `memoria.sqlite` |
| SQLite profile table | Durable facts about the user that shape most sessions | Injected before every prompt after the hot rules and stored in `memoria.sqlite` |
| SQLite + FTS5 | Everything else: decisions, names, conventions, one-off preferences | `memoria_search` |
| Original Pi JSONL sessions | What was actually said, including old branches and pre-compaction messages | `memoria_sessions`, with file and line citations |

"Start every sentence with `beep_boop`" belongs in hot memory: even a session starting with "Hello" must obey it. "The user is a night-shift nurse in Manila" belongs in profile memory: it changes how most scheduling and planning answers are framed. "The user likes apples" belongs in long-term SQLite with tags such as `fruit` and `preferences`: a fruit recommendation supplies the retrieval cue.

The model decides what to save and when to search; nothing is extracted automatically. Before saving, it searches for related memories, keeps unchanged facts, and edits existing ones when information changes. SQLite rejects repeated identical adds; differently worded paraphrases depend on the model's judgment.

Every entry stores one claim and stays within 300 characters in all three stores. Split independent claims into separate entries. A list that is itself the claim stays in one entry. When a fact needs a document, put the document in a workspace file and store the claim, path, and verification date in memory. The cap is hard: a write over 300 characters fails and changes nothing.

## Hot memory

Hot rules live in the `hot_memories` table in `memoria.sqlite`. The prompt receives only the rendered rules, never IDs, priorities, or a filesystem path:

```md
- Start every sentence with beep_boop.
```

Priority is **0–100** (default 50) and controls eviction order only. The rendered block must fit in **5,000 UTF-16 code units**, and a single rule is limited to **300 characters**; IDs, priorities, timestamps, and the wrapper do not consume the block budget. Content is single-line; CR, LF, U+2028, and U+2029 are rejected.

Duplicate adds reuse the existing row and consume no capacity. When space is needed, strictly lower-priority rules are archived to long-term SQLite with tag `hot-archive` in the same transaction as the new write. If that cannot free enough room, the write fails and nothing changes.

`memoria_search` returns hot rules first, then profile facts, then long-term memories, and supports reading an `h_`, `p_`, or `m_` ID directly. Hot and profile results carry no tags, so a tag filter returns long-term memories only.

## Profile memory

Profile facts live in the `profile_memories` table in `memoria.sqlite`. The prompt receives only the rendered facts, never IDs, positions, timestamps, or a filesystem path:

```md
- The user is a night-shift nurse in Manila.
- The user has a nut allergy, including pistachio.
```

Profile memory is for durable facts that change how the agent answers in most sessions: identity, role, timezone, recurring schedule, health and safety constraints, communication preferences, and key people. It is not for instructions, one-off details, guesses, or secrets.

The rendered block must fit in **3,000 UTF-16 code units**, and a single entry is limited to **300 characters**. Content is single-line like hot memory. Profile entries are **never evicted or archived automatically**: when either limit would be exceeded, the write fails, rolls back, and reports current usage, the overage, and the largest entries. Shorten the fact, delete an entry explicitly, or save it in long-term memory. Hot instructions take precedence if a hot rule and a profile fact conflict.

If `memoria.sqlite` cannot be opened, neither hot rules nor profile facts are injected. The prompt status reports that memory is unavailable instead of presenting empty blocks.

> [!WARNING]
> Do not edit `memoria.sqlite` directly. Use the memoria tools instead.

## Recall

Keyword search uses the supplied terms with prefix matching and English stemming, not automatic terminology rewriting. Save personal shorthand as an ordinary fact containing both forms, for example `The user's shorthand piem refers to the pi-extensions monorepo.` Searching `piem` then retrieves that fact; use its meaning for a follow-up search when needed. Session search has no recency or project filter. For "remember when" questions, search sessions and cite the original entries; follow `next_offset`/`next_text_offset`, and check `warnings` and `exhausted`. A partial or failed search is never proof of absence.

## Tools

| Tool | Purpose |
|---|---|
| `memoria_add` | Save a fact to SQLite, a startup rule to hot memory, or a durable user fact to profile memory |
| `memoria_edit` | Change content, tags, priority, or hot/profile text by ID |
| `memoria_delete` | Remove a memory by `h_`, `p_`, or `m_` ID |
| `memoria_search` | Search profile, hot, and long-term SQLite memory with keywords, modes, and exact tags |
| `memoria_sessions` | Search, read a window of, or list original Pi session entries with citations |

Tool replies are compact; oversized results spill to a private `pi-memoria-result-*` file.

**Add a fact:**

```json
{"content":"The user likes apples.","tags":["fruit","preferences"]}
```

**Add a hot rule:**

```json
{"store":"hot","content":"Start every sentence with beep_boop.","priority":90}
```

**Add a profile fact:**

```json
{"store":"profile","content":"The user is a night-shift nurse in Manila."}
```

**Search memories:**

```json
{"query":"kubernetes deploy","mode":"all","tags":["infrastructure"]}
```

**Search sessions:**

```json
{"query":"deadline","role":"user","after":"2025-03-04","before":"2025-03-05"}
```

A bare date in `after` or `before` means local midnight in the host timezone, so `after` is inclusive and `before` is exclusive of a whole local day. Timestamps must carry `Z` or a numeric offset.

**Read a session entry:**

```json
{"action":"read","path":"/absolute/path/to/session.jsonl","line":42}
```

- **Add:** `store` is `long_term` (default), `hot`, or `profile`; long-term memory accepts `tags` and `source`. Identical content is reused with `created: false`; edits are the only way to change a fact. All three stores cap content at 300 characters. Long-term memory also allows 30 tags and a 300-character source. Hot rules share a 5,000-character rendered budget and ignore tags/source. Profile facts share a 3,000-character rendered budget and ignore tags/source.
- **Upgrading:** entries written before the 300-character cap can be longer. They remain readable and searchable. Any edit must bring the content to 300 characters or fewer. The extension never truncates or deletes oversized entries automatically.
- **Edit/delete:** pass an `id` (`m_` for long-term, `h_` for hot, `p_` for profile) and only the fields to change. `expected_revision` (profile/long-term) or hot `expected_content` catches concurrent writes. Deletion never archives hot or profile entries and never erases sessions.
- **Search:** `memoria_search` searches profile, hot, and long-term SQLite memory. Hot results are listed first, then profile, then long-term. `tags` match exactly, case-sensitively, and exclude hot and profile entries. `mode` is `any` (default), `all`, `phrase`, or `literal`; a long-term miss falls back to a literal scan and reports the mode used. Read any memory with its `h_`, `p_`, or `m_` ID; long content paginates via `text_offset`.
- **Sessions:** decoded JSON is searched, including hidden, ignored, and inactive-branch files. Results carry path/line citations. Symlinks are never followed during recursive search, so a link to an outside tree is not traversed or read; an in-root symlinked archive remains searchable through its canonical target path. Reads authorize only the canonical path, and a file that disappears mid-search is skipped with a warning. `exhausted: true` means every accessible root was scanned without errors; warnings mean partial results, never absence.

## Configuration

<details>
<summary><strong>Environment variables and storage layout</strong></summary>

| Variable | Effect |
|---|---|
| `PI_CODING_AGENT_DIR` | Pi's agent directory; memoria defaults to its `memoria/` child and looks for managed ripgrep in its `bin/` child |
| `PI_MEMORIA_DIR` | Override the single global memory directory |
| `PI_MEMORIA_SESSION_DIRS` | JSON array of additional absolute session roots |
| `PI_MEMORIA_TIMESTAMPS` | `utc` keeps stored timestamps unchanged in tool output; unset or any other value renders them in the host timezone with a numeric offset |

```text
~/.pi/agent/memoria/
├── memoria.sqlite
├── memoria.sqlite-wal
└── memoria.sqlite-shm
```

Database startup recognizes truly empty stores and the exact current memoria v4 schema. Existing v3 and older stores are refused rather than migrated. Foreign, future, customized, or unsupported schemas are refused before chmod or journal-mode changes. Older package versions refuse a v4 store.

Database/companion files must be regular single-link files, and existing directory components cannot be symlinks. Unsafe `-wal`, `-shm`, `-journal` aliases and orphan companions are refused. A regular companion observed with zero links during SQLite last-close is rechecked by name, at most 32 times; it is never accepted as an unlinked file. Main-file unlink, nonregular entries and multiple links remain fatal. Ownership inspection uses a private mode-0700 temporary snapshot of the database/WAL/journal, because even SQLite READONLY can alter original SHM read marks. Snapshot files use 0600, copying uses a fixed-size buffer with bounded change retries, and cleanup runs on success/failure. Startup inspection is linear in stored bytes and needs temporary disk capacity; normal queries do not copy the store. Companion disappearance between stat/open or unlink of the same opened companion restarts the bounded snapshot inspection; identity changes and other open errors are not ignored. Concurrent supported startup still re-attests under its initialization transaction. WAL-mode selection retries only the driver's numeric SQLITE_BUSY condition, rechecking path safety on every attempt within a five-second deadline; other errors fail immediately. These are focused startup checks, not an OS lease against uncoordinated path/schema mutations by another process.

Session search prefers Pi's managed `<agent-dir>/bin/rg` (`rg.exe` on Windows), then inherited PATH if the managed executable is missing (ENOENT). Permission errors or other operational failures are reported, not hidden by fallback. Resolution is retried on each search so a binary provisioned after extension loading is recognized. `PI_CODING_AGENT_DIR` uses the same absolute/tilde normalization as the memory configuration; `PI_MEMORIA_DIR` does not move the managed-bin location. Explicit executable overrides for custom callers/tests remain authoritative.

Memoria never downloads binaries or changes PATH. Normal interactive Pi startup can provision missing ripgrep on supported platforms. On an offline first start, after a failed download, or where Pi cannot provision it (such as Android/Termux), install system ripgrep or provision the managed binary separately. Android/Termux users can use `pkg install ripgrep`. Reading an original entry with `action=read` does not require ripgrep.

The default session root is `<agent-dir>/sessions`; roots Pi uses are remembered across projects, capped at the newest 100 entries. Configured roots are re-added after session-derived roots, so an explicitly configured archive is never the entry evicted by that bound; when old custom roots are evicted, the prompt status reports the count and points to `PI_MEMORIA_SESSION_DIRS`. Changing `PI_MEMORIA_DIR` selects a different store without migrating the old one, project `cwd` is never used to choose it, and no data is sent over the network. A malformed path override falls back to the host default paths and is reported in the prompt status instead of escaping the session handler.

Oversized tool results spill a private complete payload under the OS temporary directory. Spill directories are pruned to at most 100 entries and 24 hours, checked at most once per hour before a new spill; on a shared temporary directory, only directories owned by the current user are removed. Crash-left `pi-memoria-inspection-*` startup snapshots are pruned after one hour with the same ownership check.

</details>

## Performance

<details>
<summary><strong>Benchmark: 10,000 memories and 50,000 session entries (11.9 MB)</strong></summary>

| Operation | Median | p95 |
|---|---:|---:|
| Selective SQLite FTS5 lookup | 0.093 ms | 0.119 ms |
| Exact-tag filtered FTS5 lookup (10,000 matching rows) | 6.308 ms | 7.365 ms |
| Literal SQLite full scan | 4.709 ms | 5.094 ms |
| Hot-file refresh with locking (historical) | 0.148 ms | 0.249 ms |
| Session match near the end of the corpus | 26.776 ms | 34.777 ms |
| Absent session term, complete scan | 4.325 ms | 5.172 ms |

`npm run bench` recreates this synthetic corpus in a temporary directory. These historical warm-cache medians were measured on Linux, Node 24.20, Ryzen 5 7500F, including `rg` startup; the hot row predates the SQLite hot table and is retained only as history. They are not current Node 26.12/Pi 1.6.0 acceptance evidence. Indexed lookups stay fast; scans grow with corpus size. Not a performance guarantee.

</details>

## Development

From the monorepo root:

```sh
npm --prefix packages/pi-memoria install --ignore-scripts --legacy-peer-deps --workspaces=false
npm run link-host
npm --prefix packages/pi-memoria run verify
npm --prefix packages/pi-memoria run bench
```

No package-local lockfile is currently committed, so `npm ci` is not a fresh-checkout setup command. The shared host-link helper preserves working dependencies and only repairs missing/broken links.

There is no build step: Pi loads `index.ts` directly. `src/database.ts` owns persistence, `src/hot-memory.ts` owns the hot model and prompt renderer, `src/profile-memory.ts` owns the profile model and capacity diagnostics, and `src/sessions.ts` owns session search; `index.ts` wires them to lifecycle events and the tool schemas. Tests use temporary directories, real SQLite FTS5, real `rg`, concurrent writers, and Pi's extension loader. Test and benchmark files are checkout-only and excluded from the published tarball. See [AGENTS.md](AGENTS.md) for architecture and contribution rules.

## Support and contact

If pi-memoria is useful to you, you can support its development on
[Ko-fi](https://ko-fi.com/rcsaquino).

<a href='https://ko-fi.com/rcsaquino' target='_blank'><img height='72' style='border:0px;height:72px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=3' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

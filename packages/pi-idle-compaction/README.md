<div align="center">

# pi-idle-compaction

**Native [Pi](https://github.com/earendil-works/pi) compaction after an eligible idle period, then a fresh session seeded with the summary and retained tail.**

[Installation](#installation) · [Behavior](#when-it-compacts) · [Coordination](#background-coordination) · [Development](#development) · [Support](#support-and-contact)

</div>

A standalone extension using Node built-ins and the public Pi API. No runtime npm dependencies, required companion package, extra model provider, or child agent. It calls Pi's native compaction rather than replacing the summarization prompt or retention policy. After a successful idle compaction, it starts a fresh session the way `/new` does and seeds it with the summary and the retained tail.

## Requirements

- **Node.js `>=26.12.0 <27`**, as declared by this package.
- Pi coding-agent peer **`>=1.6.0 <2`**.
- Maintained offline baseline: Linux x64, Node 26.12.0, Pi 1.6.0. Earlier 26.10/26.11 runs and Pi 1.1/1.2 are historical; other platforms and future APIs require their own checks.

Production does not need a package-local `node_modules` directory. Development tests need only this package's tools and the Pi host.

## Installation

```sh
pi install npm:pi-idle-compaction
```

Until the package is published, install it from a clone:

```sh
pi install ./pi-extensions/packages/pi-idle-compaction
```

Keep a local clone in place. Use `/reload` in an idle session when you intend to activate the new runtime. This package works with no other package from this repository installed. Do not also retain another copied entry for the same extension in automatic discovery.

To remove registration, use `pi remove <installed-source>` and safely reload. This does not remove other packages, skills, or runtime state. The package does not uninstall other extensions, alter another extension, edit settings, or restart the host automatically.

## When it compacts

All of the following must be true:

1. A **60-minute idle timer** has elapsed in a TUI/RPC host.
2. Estimated context is at least **100,000 tokens**.
3. New user/assistant history exists since the last compaction, including a user turn newer than that compaction, and this history leaf has not already been attempted.
4. The parent is idle, with no pending messages.
5. Supported background admission checks are healthy and idle.
6. Those conditions still hold after asynchronous checks.

Input, agent/tool starts, dialogs, history navigation, compaction, and shutdown invalidate or suspend admission. Busy or unknown supported background state defers another full idle period. The same unchanged history is not retried after an attempt or failure. Print/JSON child or batch sessions do not run idle timers.

Compaction uses only `ctx.compact({ onComplete, onError })`. Pi's normal model selection, summarization instructions, reserve/retention budgets, and compaction settings remain in control. A real compaction may incur its normal model request/cost.

## New session after compaction

When the idle timer triggers compaction and Pi reports success, the extension starts a new session the way `/new` does, then seeds it with the compaction summary and the messages Pi retained after the cut. The old session stays on disk with its full history and compaction entry; nothing is deleted.

The new session contains:

- Pi's compaction summary for the summarized span.
- The retained tail in order, including any messages that arrived after compaction.

Model selection and the system prompt come from the new session, not the old one.

**Failure handling:**

- If the session has new input or pending messages at handoff, the old session remains compacted and the new-session request is dropped.
- If compaction fails, the old session is untouched and no new session is requested.
- If another extension cancels the switch, the old session remains compacted.

The host exposes `ctx.newSession()` only to command handlers, so the adapter dispatches the internal `idle-compact-rotate` command through `pi.sendUserMessage(..., { expandPromptTemplates: true })`. The command calls `ctx.newSession()` and makes no model request. Both actions require a TUI or RPC host, as with compaction. `/idle-compact status` shows the handoff state.

Native Pi controls:

```text
/idle-compact status
/idle-compact on
/idle-compact off
```

`idle-compact-rotate` is an internal command used by the compaction handoff; it is not part of the normal control surface.

On/off is session-local and in memory. A fresh extension runtime defaults to enabled; reapply an intentional `off` after reload. These are Pi commands, not Telegram bot-menu commands.

## Background coordination

### Optional background-work providers

Any extension may register a synchronous `idle-compaction.background-work.v1` provider for its active runs. If no provider is registered, compaction proceeds on its ordinary idle, history and token checks. This package works standalone; installing it alongside another package does not imply that package's work is covered.

The guard can read reviewed process-local v1 background registries. Unknown versions, malformed items, throwing providers, asynchronous results, duplicates, same-session active work, and any active global-scope work defer compaction.

Other extensions can explicitly use `registerBackgroundWorkProvider()` from `background.mjs` with neutral key `idle-compaction.background-work.v1`. Providers return bounded synchronous items containing only `id` and `sessionId`; optional reconciliation/wake metadata must follow that contract. Old disposers cannot unregister a replacement provider.

Providers may set `scope: 'session'` (default) or `scope: 'global'`. Session providers block compaction when their items match the current session. Global providers block compaction while any item is active, regardless of session, and are intended for detached work such as background workers.

> [!IMPORTANT]
> This is not an OS-wide job supervisor. Arbitrary shell processes, remote jobs, and private extension state are invisible. This package does not register a provider itself. Other background-capable packages may or may not register one. `@rcsaquino/pi-background-task`, when installed, registers a global-scope provider for its running workers; that work defers idle compaction until the workers finish. Co-installing a package does not by itself prove that its work is covered. Review status and admission integration before relying on coordination.

Provider snapshots are observations, not exclusion leases. They are rechecked after asynchronous provider admission, but cannot prevent unregistered or newly starting work.

## Development

From the monorepo root, prepare package-local development dependencies if needed:

```sh
npm --prefix packages/pi-idle-compaction install --ignore-scripts --legacy-peer-deps --workspaces=false
npm run link-host
npm --prefix packages/pi-idle-compaction run verify
```

The shared host-link helper repairs missing/broken links only. A working but different host peer is not silently replaced. Use `PI_HOST_PACKAGE_DIR` for a nonstandard host.

Development helpers under `scripts/` and the tests are checkout-only; they are excluded from the published tarball. `npm run link-host` is not available after installing the package from npm.

Runtime modules:

- `index.ts`: Pi lifecycle/command adapter and provider admission.
- `controller.mjs`: timers, thresholds, history invalidation, and lease lifetime.
- `background.mjs`: bounded provider snapshots and provider admission, without foreign runtime files.

Tests use fake timers/compaction, private local fixtures, and the actual Pi loader. A test-only preload forbids network operations. The isolated loader check requires no runtime `node_modules` or companion package. Its host-version gate accepts the declared `>=1.6.0 <2` range, not a pinned validation minor; actual public loading, registration, commands, and cleanup must still pass. A matching version alone does not establish compatibility.

Read [AGENTS.md](AGENTS.md) for race/recovery regression requirements. Passing tests does not prove a paid compaction, a real 60-minute idle soak, or activation in a running host.

## Operational boundaries

Editing source is not hot activation. An approved deployment must preserve other extensions, settings, credentials, state, and unknown locks. Back up an existing installed copy outside automatic discovery before replacing it; never leave old and new entry directories discoverable together.

Use supported reload in an idle session, or a separately approved controlled restart. Do not inject terminal input or force live compaction merely to demonstrate installation. Restore reviewed backups only while the affected runtime is safely unloaded, retaining any dependencies an old version requires.

## Support and contact

If pi-idle-compaction is useful to you, you can support its development on
[Ko-fi](https://ko-fi.com/rcsaquino).

<a href='https://ko-fi.com/rcsaquino' target='_blank'><img height='72' style='border:0px;height:72px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=3' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

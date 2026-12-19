<div align="center">

# pi-extensions

**Independent extensions for [Pi](https://github.com/earendil-works/pi): memory, Telegram, image generation, idle compaction, and background tasks.**

[![Node.js](https://img.shields.io/badge/full%20suite-Node.js%2026.12%2B-3c873a?style=flat-square)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)

[Packages](#packages) · [Installation](#installation) · [Development](#development) · [Safety](#safety-and-runtime-data) · [Support](#support-and-contact)

</div>

One repository, five separately versioned Pi packages. Install only the extensions you need. The root is a private npm development workspace, not an all-in-one Pi extension or a published npm package.

## Packages

- **[pi-memoria](packages/pi-memoria/README.md)**: global startup rules, SQLite fact recall, and cited search across past conversations.
- **[@rcsaquino/pi-telegram](packages/pi-telegram/README.md)**: standalone Telegram transport for one Pi session and one destination chat, mirroring settled turns, with attachments, steering, and explicitly requested voice replies.
- **[@rcsaquino/pi-image](packages/pi-image/README.md)**: text-to-image and image-to-image generation via the OpenRouter Images API, using the stored OpenRouter login.
- **[pi-idle-compaction](packages/pi-idle-compaction/README.md)**: native compaction after an eligible idle period, then a fresh session seeded with the summary and retained tail.
- **[@rcsaquino/pi-background-task](packages/pi-background-task/README.md)**: fresh detached background sessions from self-contained briefs, with helper waits and standalone settle notices plus list, result, and kill tools.

Each package owns its manifest, entry point, runtime dependencies, tests, README, and agent instructions. Versions and release readiness are independent; inclusion here does not imply npm publication or production activation.

## Requirements

For all packages and the complete test suite:

- **Node.js 26.12.x or newer within the 26.x line**: the maintained offline suite is exercised on Node 26.12.0; the current idle-compaction manifest requires 26.12+. Other packages have lower minimums.
- A Node-based **Pi** installation. Every package declares the same peer range, **`>=1.6.0 <2`**, and the maintained offline suite is exercised against Pi 1.6.0.
- **npm** for development tooling.
- **ripgrep (`rg`)** for memoria session search and its tests.
- On Linux, util-linux-compatible **`flock --no-fork`** for Telegram ownership. **ffmpeg** is needed for long speech assembly and the corresponding offline tests.

> [!NOTE]
> All packages share one host baseline: Pi 1.6.0 or newer within the 1.x line. A successful combined test run is not proof of every platform or provider.

## Installation

Each package installs on its own. None requires another package in this repository. The npm names below are the manifest identities; check the registry for the current release state.

| Package | npm name | Status |
|---|---|---|
| pi-memoria | `pi-memoria` | Published 0.7.2 |
| Telegram transport | `@rcsaquino/pi-telegram` | Pending first publication |
| Image generation | `@rcsaquino/pi-image` | Pending first publication |
| Idle compaction | `pi-idle-compaction` | Pending first publication |
| Background tasks | `@rcsaquino/pi-background-task` | Pending first publication |

Install a published package by its npm name:

```sh
pi install npm:<name>
```

Until a package is published, install it from a clone:

```sh
git clone https://github.com/rcsaquino/pi-extensions.git
cd pi-extensions
pi install ./packages/pi-telegram
```

Pi keeps local packages as references, so leave the clone in place. Use `pi list` to inspect configured package declarations, then `/reload` in an idle Pi session to activate a change. Remove a package by its installed source, for example:

```sh
pi remove ./packages/pi-telegram
```

Removal does not erase that extension's runtime data.

> [!IMPORTANT]
> Do not install the repository root expecting all five extensions to load. Do not register a package and a copied extension-directory entry for the same implementation. Cloning or editing files is not activation, and a service restart needs separate approval.

## Development

The shared scripts run package-local commands; they do not require dependency hoisting. Follow the package README for setup. For example, to install Telegram's development dependencies without installing every workspace:

```sh
npm --prefix packages/pi-telegram install --ignore-scripts --legacy-peer-deps --workspaces=false
```

Use the same pattern with another package directory. The root `package-lock.json` is tracked for workspace metadata and release version updates; package-local lockfiles are not committed. Package-local `npm ci` is appropriate only when a usable lockfile has deliberately been supplied. Do not replace or consolidate the existing dependency trees merely to make the root workspace uniform.

For development against an already installed Pi host:

```sh
npm run link-host
```

This helper links missing host peers and repairs dangling symlinks or a missing compiler bin link. It preserves working dependencies, does not install runtime packages, and does not rewrite lockfiles. Set `PI_HOST_PACKAGE_DIR` to the coding-agent package directory for a nonstandard installation. A working but incompatible physical peer is not automatically replaced.

Run checks from the repository root:

```sh
npm run check
npm test
npm run verify
```

The runner invokes each package's `check` or `typecheck` and `test` scripts sequentially. Root checks also run `npm run check:publication`, an offline regression suite for names, release metadata, distributable files, and documentation links. They set `PI_OFFLINE=1`, `TMPDIR`, `PI_BACKGROUND_TEST_ROOT`, and `TELEGRAM_TEST_DIR` for isolated tests. Shared scratch defaults to disposable `/tmp/pi-extensions-tests`; override it with `PI_EXTENSIONS_TEST_ROOT`.

Package development and test scripts are checkout-only: they reference `tests/` or local `scripts/` files that are excluded from published tarballs. `npm pack`/`npm install` of a release is not expected to run them.

To focus on one package:

```sh
npm --prefix packages/pi-telegram run typecheck
npm --prefix packages/pi-telegram test
```

There is no common compile step: Pi loads package TypeScript entry points directly. The root scripts are verification tooling, not production services.

## Release preparation

See [RELEASING.md](RELEASING.md) for independent package versions, npm names, dry-run checks, and the publication process, including the tag-driven `pi-memoria` workflow. The root remains private. Apart from that workflow, Git initialization, pushes, tags, GitHub releases, and npm publication are separate operator actions.

## Safety and runtime data

Extensions execute with Pi's OS permissions. They are not sandboxes, and in-process background work does not create a new security boundary.

- Keep credentials, real memory, conversation archives, Telegram downloads/cursors/locks, and private runtime state outside source control.
- Keep tests isolated from live providers, Telegram pollers, the real skill library, and global agent settings.
- Background tasks incur normal model/tool usage and keep running when their host exits; a restarted session recovers their results. Idle compaction can incur a native summarization request when it runs.
- Background-task source does not lock workspace/resources or gate authorized foreground operations behind workers. Other integrations retain their independent admission/ownership contracts (for example Telegram's single poller).
- Never delete an unknown active lock, automatically replay uncertain work, or describe an offline check as live acceptance.

See [AGENTS.md](AGENTS.md) for the repository's development and verification rules and [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Support and contact

If these extensions are useful to you, you can support their development on
[Ko-fi](https://ko-fi.com/rcsaquino).

<a href='https://ko-fi.com/rcsaquino' target='_blank'><img height='72' style='border:0px;height:72px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=3' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

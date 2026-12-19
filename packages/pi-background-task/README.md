# @rcsaquino/pi-background-task

Delegate long work by starting a fresh detached Pi session with a self-contained brief. The worker is not a reduced subagent: it is this same agent, with the same model, tools, skills, extensions, memory, and working directory, running headless in the background. It does not receive the current conversation.

## Why

A brief keeps the worker focused and cheap, and the session file lives in the normal project session directory, so a memory package's `memoria_sessions` tool can find it later when that package is installed. There is no agent registry and no skill configuration to drift.

This package works with no other package from this repository installed.

## Two purposes

Every dispatch chooses one purpose.

- **Helper** is for work the current answer depends on. Start independent subtasks, collect them with `background_wait`, and merge the results. Helper runs send no settle notice and no ETA reminder.
- **Standalone** is for work the user can continue without. Start the run, return control to the user, and let the run report with a notice when it settles. Standalone runs also send ETA reminders.

Use the quick test: if the current answer depends on the result, use helper. If the user can move on without it, use standalone.

## Requirements

- **Linux.** The manifest declares `os: linux`; other platforms are refused at install time.
- **Node.js 22.19+** and a Node-based **Pi** host at **`>=1.6.0 <2`**.
- A **`pi` executable on `PATH`** to run workers, or **`PI_BACKGROUND_PI`** set to the executable's path (for a wrapper, a version manager, or a nonstandard host).

## Installation

```sh
pi install npm:@rcsaquino/pi-background-task
```

Until the package is published, install it from a clone:

```sh
pi install ./pi-extensions/packages/pi-background-task
```

Run `/reload` in an idle session to activate it. If the worker binary is not `pi` on `PATH`, set `PI_BACKGROUND_PI` in the environment that starts Pi. A missing binary fails the dispatch with the command and the override in the error message.

## Tools

| Tool | Purpose |
|---|---|
| `background_task` | Start a fresh detached `pi -p` run with the brief and return a run id; requires `purpose: "helper"` or `purpose: "standalone"` |
| `background_eta` | Rebase a running standalone task's ETA from now and restart its reminder window |
| `background_list` | Purpose, status, elapsed time, pid, and report path for this session's runs |
| `background_result` | Paged report text, with stderr tail fallback when nothing was produced |
| `background_wait` | Wait for a helper task to settle and return its report; times out as still-running |
| `background_kill` | SIGTERM the process group, SIGKILL after 4s |

## Behavior

- Command: `$PI_BACKGROUND_PI` (default `pi`) `--session-id <run id> --name <title> -p <prompt>` with `detached: true`, so the worker survives this process. `<prompt>` is the caller's task prefixed by a fixed operational note: the worker has no prior conversation history, cannot ask questions, must end with a report, and must not nest dispatch unless the task requires it.
- The note travels in the user message, so the system prompt and brief are the worker's only initial context.
- A helper run has no settle notice and no ETA reminder. Collect it with `background_wait`, or read partial output and its final report with `background_result`. `background_wait` rejects a standalone run and directs the caller to `background_result`.
- A standalone run carries `eta_minutes` (default 10). A run still going past its ETA sends a follow-up turn asking for a revised estimate to relay, then keeps checking once per current estimate. `background_eta` rebases that window from now, so the next check follows the new promise. If no estimate is recorded by the next interval, the run raises an ETA error instead of another reminder, and repeats it until one lands or the run is killed. A run that beats its ETA sends only the settle notice. The reminder carries facts and the obligation to tell the user; wording is left to the agent. `background_eta` applies only to standalone runs.
- One settle notice per standalone run, injected with `pi.sendMessage(..., { triggerTurn: true, deliverAs: "followUp" })`, carrying a 1,200 character excerpt and the run id. An explicit `background_kill` settles silently: no follow-up notice, but its report and `background_result` stay available. A helper run also settles silently and records `notified: true`, so recovery never retries it.
- A dispatch that fails before the worker starts records `status: "failed"`, `notified: true`, and its purpose. The caller sees the dispatch error, and `session_start` recovery does not announce it later.
- At most four concurrent runs per session, and at most two nesting levels.
- No timeout. A stuck run is stopped with `background_kill`.
- Runs are recovered on `session_start`: a dead pid finalizes the run, a settled standalone result is re-sent when it was never delivered, and a helper result stays silent. A running helper is watched but never reminded.
- A running worker is visible to `pi-idle-compaction` through a process-local global-scope provider. That package defers idle compaction while any worker is alive. The provider is inert when the idle-compaction package is absent; it does not change the prompt, tools, or run lifecycle.
- Artifacts are pruned on `session_start` and after recovery: a settled run is deleted when it is older than 30 days or beyond the newest 25 runs for that session, whichever comes first. Running runs and runs whose notice was never delivered are never deleted. The worker sessions are not touched.

## Layout

Artifacts live outside the session store:

```
<agent dir>/background/<parent session id>/<run id>/
  meta.json    status, purpose, pid, timestamps, exit code, notified and ETA fields
  task.md      the dispatched prompt (note plus task)
  report.md    worker stdout (the final answer)
  stderr.log   worker stderr
```

The worker session itself is written by Pi to the normal project session directory, next to every other session.

Metadata written by older versions used a `notify` boolean. It is read as `helper` when false and `standalone` when true or missing, then rewritten with `purpose` on the next update.

## Notes

- Print mode does not stream, so the report appears only when the run ends.
- If the Telegram package is installed, `telegram_send` exists in the worker but refuses because it needs an inbound Telegram request context.
- The worker sees only the brief. It does not see the current conversation, and anything said afterward is invisible to it.
- The global provider reports only runs from this Pi process. A worker launched by another Pi process is not visible to this process's idle compaction admission.

## Development

```sh
npm --prefix packages/pi-background-task install --ignore-scripts --legacy-peer-deps --workspaces=false
npm --prefix packages/pi-background-task run check
npm --prefix packages/pi-background-task test
```

## Support and contact

If these extensions are useful to you, you can support their development on
[Ko-fi](https://ko-fi.com/rcsaquino).

<a href='https://ko-fi.com/rcsaquino' target='_blank'><img height='72' style='border:0px;height:72px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=3' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

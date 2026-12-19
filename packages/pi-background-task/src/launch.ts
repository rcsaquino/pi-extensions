import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";

export const WORKER_NOTE =
  "[Background job] This is a fresh detached session started by the background_task tool. " +
  "You have no prior conversation history; the assignment below is your entire brief. " +
  "No one will read intermediate output or answer questions; do not ask for confirmation. " +
  "Carry out the assignment below and finish with a concise plain-text report: what you did, " +
  "files or paths produced, verification, and any blockers. Do not dispatch another background " +
  "task unless the assignment explicitly requires it.";

/** Prefix a task with the operational contract the worker needs to finish unattended. */
export function buildWorkerPrompt(task: string): string {
  return `${WORKER_NOTE}\n\n---\n\n${task}`;
}

export interface LaunchOptions {
  childSessionId: string;
  title: string;
  prompt: string;
  cwd: string;
  reportPath: string;
  stderrPath: string;
  depth: number;
}

export interface LaunchResult {
  pid: number;
  exited: Promise<number | null>;
}

/** Start a fresh detached `pi -p` process whose stdout is the report. */
export function launchDetached(options: LaunchOptions): LaunchResult {
  const out = openSync(options.reportPath, "a", 0o600);
  const err = openSync(options.stderrPath, "a", 0o600);
  const command = process.env.PI_BACKGROUND_PI ?? "pi";
  try {
    const child = spawn(command, [
      "--session-id", options.childSessionId,
      "--name", options.title,
      "-p", options.prompt,
    ], {
      cwd: options.cwd,
      detached: true,
      stdio: ["ignore", out, err],
      env: {
        ...process.env,
        PI_BACKGROUND_DEPTH: String(options.depth),
        PI_BACKGROUND_RUN: options.childSessionId,
      },
    });
    const exited = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("exit", code => resolve(code));
    });
    if (!child.pid) throw new Error(`The background worker did not start: ${command}. Install Pi on PATH or set PI_BACKGROUND_PI to the Pi executable.`);
    child.unref();
    return { pid: child.pid, exited };
  } finally {
    closeSync(out);
    closeSync(err);
  }
}

/** Signal the detached process group, falling back to the bare process. A non-positive or
 * unsafe pid is refused rather than widened to pid 0, which targets the caller's own group. */
function signal(pid: number, name: NodeJS.Signals): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  for (const target of [-pid, pid]) {
    try { process.kill(target, name); return true; } catch { /* try the next target */ }
  }
  return false;
}

export function terminate(pid: number): boolean {
  return signal(pid, "SIGTERM");
}

/** Escalate after SIGTERM does not take the group down. */
export function forceKill(pid: number): boolean {
  return signal(pid, "SIGKILL");
}

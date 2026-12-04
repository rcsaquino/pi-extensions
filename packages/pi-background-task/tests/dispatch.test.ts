import { strict as assert } from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import backgroundTask from "../index.ts";
import { listRuns, readMeta } from "../src/store.ts";

interface Result {
  text: string;
  id: string;
}

function harness(root: string) {
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const notices: string[] = [];
  const tools = new Map<string, { execute: (...args: never[]) => unknown }>();
  const pi = {
    on(event: string, handler: (...args: never[]) => unknown) { handlers.set(event, handler); },
    registerTool(tool: { name: string; execute: (...args: never[]) => unknown }) { tools.set(tool.name, tool); },
    sendMessage(message: { content: string }) { notices.push(message.content); },
  } as unknown as ExtensionAPI;
  backgroundTask(pi);
  const ctx = {
    sessionManager: { getSessionId: () => "parent", getSessionFile: () => join(root, "session.jsonl") },
    cwd: root,
  } as unknown as ExtensionContext;
  return { handlers, notices, tools, ctx };
}

function isolate(t: { after: (fn: () => unknown) => void }, root: string) {
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  const previousWorker = process.env.PI_BACKGROUND_PI;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgent;
    if (previousWorker === undefined) delete process.env.PI_BACKGROUND_PI; else process.env.PI_BACKGROUND_PI = previousWorker;
    await rm(root, { recursive: true, force: true });
  });
}

async function dispatch(harnessed: ReturnType<typeof harness>, params: Record<string, unknown>): Promise<Result> {
  const result = await harnessed.tools.get("background_task")!.execute("call" as never, params as never, undefined as never, undefined as never, harnessed.ctx as never) as {
    content: Array<{ text: string }>;
    details: { id: string };
  };
  return { text: result.content[0].text, id: result.details.id };
}

async function untilSettled(id: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await readMeta("parent", id))?.status !== "running") {
      await delay(100);
      return;
    }
    await delay(20);
  }
  assert.fail(`run ${id} did not settle`);
}

test("helper settles silently while standalone announces", async t => {
  const root = await mkdtemp(join(tmpdir(), "pi-background-dispatch-"));
  isolate(t, root);
  const worker = join(root, "fake-pi");
  await writeFile(worker, "#!/bin/sh\necho \"fake worker report\"\nexit 0\n");
  await chmod(worker, 0o755);
  process.env.PI_BACKGROUND_PI = worker;
  await writeFile(join(root, "session.jsonl"), "{}\n");
  const h = harness(root);

  const helper = await dispatch(h, { title: "helper", task: "do nothing", purpose: "helper", eta_minutes: 3, cwd: root });
  assert.match(helper.text, /Helper mode/);
  assert.match(helper.text, /background_wait/);
  assert.doesNotMatch(helper.text, /notice arrives/);
  await untilSettled(helper.id);
  const helperMeta = await readMeta("parent", helper.id);
  assert.equal(helperMeta?.purpose, "helper");
  assert.equal(helperMeta?.etaMinutes, undefined, "helper runs do not carry an ETA");
  assert.equal(helperMeta?.status, "done");
  assert.equal(helperMeta?.notified, true);
  assert.equal(h.notices.length, 0, "a helper run must not produce a notice");

  const standalone = await dispatch(h, { title: "standalone", task: "do nothing", purpose: "standalone", eta_minutes: 4, cwd: root });
  assert.match(standalone.text, /Standalone mode/);
  assert.match(standalone.text, /ETA 4m/);
  assert.match(standalone.text, /notice arrives/);
  assert.match(standalone.text, /Do not poll or wait/);
  await untilSettled(standalone.id);
  const standaloneMeta = await readMeta("parent", standalone.id);
  assert.equal(standaloneMeta?.purpose, "standalone");
  assert.equal(standaloneMeta?.etaMinutes, 4);
  assert.equal(standaloneMeta?.status, "done");
  assert.equal(h.notices.length, 1, "a standalone run must produce exactly one notice");
  assert.match(h.notices[0], /Background task finished/);
});

test("purpose is required and validated before any run is created", async t => {
  const root = await mkdtemp(join(tmpdir(), "pi-background-purpose-"));
  isolate(t, root);
  const worker = join(root, "fake-pi");
  await writeFile(worker, "#!/bin/sh\nexit 0\n");
  await chmod(worker, 0o755);
  process.env.PI_BACKGROUND_PI = worker;
  await writeFile(join(root, "session.jsonl"), "{}\n");
  const h = harness(root);

  await assert.rejects(
    h.tools.get("background_task")!.execute("call" as never, { title: "missing", task: "do nothing", cwd: root } as never, undefined as never, undefined as never, h.ctx as never) as Promise<unknown>,
    /Purpose must be/,
  );
  await assert.rejects(
    h.tools.get("background_task")!.execute("call" as never, { title: "bad", task: "do nothing", purpose: "other", cwd: root } as never, undefined as never, undefined as never, h.ctx as never) as Promise<unknown>,
    /Purpose must be/,
  );
  assert.deepEqual(await listRuns("parent"), [], "invalid purpose must fail before a run is created");
});

test("a dispatch failure is marked notified and is not announced on recovery", async t => {
  const root = await mkdtemp(join(tmpdir(), "pi-background-dispatch-fail-"));
  isolate(t, root);
  process.env.PI_BACKGROUND_PI = join(root, "missing-pi");
  await writeFile(join(root, "session.jsonl"), "{}\n");
  const h = harness(root);

  await assert.rejects(
    h.tools.get("background_task")!.execute("call" as never, { title: "missing", task: "do nothing", purpose: "standalone", cwd: root } as never, undefined as never, undefined as never, h.ctx as never) as Promise<unknown>,
    /did not start/,
  );
  const runs = await listRuns("parent");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].purpose, "standalone");
  assert.equal(runs[0].status, "failed");
  assert.equal(runs[0].notified, true, "the caller already saw the dispatch error");

  await h.handlers.get("session_start")!({} as never, h.ctx as never);
  await delay(900);
  assert.equal(h.notices.length, 0, "recovery must not announce a dispatch failure");
});

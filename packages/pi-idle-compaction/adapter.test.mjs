import test from 'node:test';
import assert from 'node:assert/strict';
import idleCompaction from './index.ts';
import { registerBackgroundWorkProvider } from './background.mjs';

const IDLE_MS = 60 * 60 * 1000;
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness(options = {}) {
  const handlers = new Map();
  const commands = new Map();
  const sent = [];
  const notices = [];
  const state = {
    mode: options.mode ?? 'tui',
    idle: true,
    pending: false,
    tokens: 120_000,
    leaf: 'leaf-1',
    branch: options.branch ?? [{ type: 'message', message: { role: 'assistant' } }],
    tail: options.tail ?? [{ role: 'user', content: 'next' }, { role: 'assistant', content: 'reply' }],
    sessionFile: '/sessions/old.jsonl',
    compactCalls: 0,
    compactOptions: undefined,
    newSessionCalls: 0,
    newSessionOptions: undefined,
    sessionWrites: [],
    cancelled: false,
  };
  const pi = {
    on(event, handler) { handlers.set(event, handler); },
    registerCommand(name, definition) { commands.set(name, definition); },
    sendUserMessage(message, sendOptions) { sent.push({ message, sendOptions }); },
  };
  idleCompaction(pi);
  const ctx = {
    mode: state.mode,
    isIdle: () => state.idle,
    hasPendingMessages: () => state.pending,
    getContextUsage: () => ({ tokens: state.tokens }),
    sessionManager: {
      getSessionId: () => 'session-1',
      getLeafId: () => state.leaf,
      getBranch: () => state.branch,
      getSessionFile: () => state.sessionFile,
      buildSessionContext: () => ({ messages: state.tail }),
    },
    compact: compactOptions => {
      state.compactCalls++;
      state.compactOptions = compactOptions;
    },
    newSession: async newSessionOptions => {
      state.newSessionCalls++;
      state.newSessionOptions = newSessionOptions;
      await newSessionOptions.setup({
        appendCompaction: (...args) => state.sessionWrites.push(['compaction', ...args]),
        appendMessage: message => state.sessionWrites.push(['message', message]),
      });
      return { cancelled: state.cancelled };
    },
    ui: { notify(message) { notices.push(message); } },
  };
  return {
    state, handlers, commands, sent, notices, ctx,
    dispatch: event => handlers.get(event)({}, ctx),
    command: (name, args = '') => commands.get(name).handler(args, ctx),
    status: async () => {
      await commands.get('idle-compact').handler('status', ctx);
      return notices.at(-1);
    },
  };
}

async function compact(h) {
  const before = h.state.compactCalls;
  h.timers.tick(IDLE_MS);
  await flush();
  await flush();
  assert.equal(h.state.compactCalls, before + 1, 'the idle timer must request one compaction');
  h.state.compactOptions.onComplete({
    summary: 'Goal and progress',
    tokensBefore: 120_000,
    details: { readFiles: ['a.ts'] },
    usage: { input: 10 },
  });
  await flush();
  await flush();
}

function withTimers(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  return t.mock.timers;
}

test('session_start arms the idle timer only in tui and rpc modes', async t => {
  const timers = withTimers(t);
  for (const mode of ['tui', 'rpc']) {
    const h = harness({ mode });
    h.timers = timers;
    await h.dispatch('session_start');
    assert.match(await h.status(), /^Enabled: 60 minutes idle, at least 100000 tokens context\. idle timer armed\./);
    await h.dispatch('session_shutdown');
  }
  for (const mode of ['print', 'json', 'batch']) {
    const h = harness({ mode });
    await h.dispatch('session_start');
    assert.match(await h.status(), /^Disabled: .* disabled\./);
  }
});

test('successful idle compaction requests rotation and seeds a fresh session', async t => {
  const timers = withTimers(t);
  const h = harness();
  h.timers = timers;
  await h.dispatch('session_start');
  await compact(h);

  assert.deepEqual(h.sent, [{ message: '/idle-compact-rotate', sendOptions: { expandPromptTemplates: true } }]);
  assert.match(await h.status(), /New session after compaction: requested\./);

  await h.command('idle-compact-rotate');
  assert.equal(h.state.newSessionCalls, 1);
  assert.equal(h.state.newSessionOptions.parentSession, '/sessions/old.jsonl');
  assert.deepEqual(h.state.sessionWrites, [
    ['compaction', 'Goal and progress', null, 120_000, { readFiles: ['a.ts'] }, false, { input: 10 }],
    ['message', { role: 'user', content: 'next' }],
    ['message', { role: 'assistant', content: 'reply' }],
  ]);
  assert.match(await h.status(), /New session after compaction: started\./);
  await h.dispatch('session_shutdown');
});

test('rotation command reports no pending handoff and drops a busy session', async t => {
  const timers = withTimers(t);
  const h = harness();
  h.timers = timers;
  await h.command('idle-compact-rotate');
  assert.match(await h.status(), /New session after compaction: no pending rotation\./);

  await h.dispatch('session_start');
  await compact(h);
  h.state.idle = false;
  await h.command('idle-compact-rotate');
  assert.equal(h.state.newSessionCalls, 0);
  assert.match(await h.status(), /New session after compaction: cancelled: session became busy\./);
  await h.dispatch('session_shutdown');
});

test('rotation command reports cancellation by another extension and shutdown clears it', async t => {
  const timers = withTimers(t);
  const h = harness();
  h.timers = timers;
  await h.dispatch('session_start');
  await compact(h);
  h.state.cancelled = true;
  await h.command('idle-compact-rotate');
  assert.equal(h.state.newSessionCalls, 1);
  assert.match(await h.status(), /New session after compaction: cancelled by another extension\./);

  await h.dispatch('session_shutdown');
  h.state.cancelled = false;
  await h.dispatch('session_start');
  await compact(h);
  await h.dispatch('session_shutdown');
  await h.command('idle-compact-rotate');
  assert.equal(h.state.newSessionCalls, 1, 'shutdown discards a pending rotation');
  assert.match(await h.status(), /New session after compaction: no pending rotation\./);
});

test('a registered global background-work provider defers compaction', async t => {
  const timers = withTimers(t);
  const h = harness();
  h.timers = timers;
  let active = true;
  const dispose = registerBackgroundWorkProvider({
    name: 'adapter-test-background',
    scope: 'global',
    listActiveWork: () => active ? [{ id: 'run-1', sessionId: 'other-session' }] : [],
  });
  t.after(() => dispose());

  await h.dispatch('session_start');
  h.timers.tick(IDLE_MS);
  await flush();
  await flush();
  assert.equal(h.state.compactCalls, 0, 'active background work defers compaction');

  active = false;
  h.timers.tick(IDLE_MS);
  await flush();
  await flush();
  assert.equal(h.state.compactCalls, 1, 'idle background state admits the deferred attempt');
  await h.dispatch('session_shutdown');
});

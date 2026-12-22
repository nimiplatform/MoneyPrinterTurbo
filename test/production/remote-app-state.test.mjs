import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const testRoot = path.resolve('.nimi/local/test/remote-app-state');
await mkdir(testRoot, { recursive: true });
await build({
  entryPoints: ['src/shell/remote-studio-state.ts'],
  outdir: testRoot,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outExtension: { '.js': '.mjs' },
});

const { EMPTY_REMOTE_STUDIO_STATE, resolveRemoteStudioState } = await import(
  pathToFileURL(path.join(testRoot, 'remote-studio-state.mjs'))
);

function makeScope(connectionKey, bindingId, sourceRevision = 1, displayName = 'Home PC') {
  const controller = new AbortController();
  return {
    viewKey: connectionKey,
    signal: controller.signal,
    client: {
      primary: { bindingId, displayName },
      sourceRevision,
    },
  };
}

function makeSnapshot({
  identityStatus = 'signed-in',
  identityViewKey = 'identity-1',
  accountId = 'acct-1',
  identitySignal = new AbortController().signal,
  runtime = { status: 'disconnected' },
  pendingRevocation = false,
  revoked = pendingRevocation,
  webView = null,
} = {}) {
  return {
    identity:
      identityStatus === 'signed-in'
        ? {
            status: 'signed-in',
            user: { displayName: 'User', accountId },
            viewKey: identityViewKey,
            signal: identitySignal,
          }
        : { status: identityStatus },
    runtime,
    busy: 'none',
    issue: null,
    pendingRevocation,
    revoked,
    webView: revoked ? null : webView,
    view: revoked || identityStatus !== 'signed-in'
      ? null
      : webView ?? (runtime.status === 'connected'
        ? { viewKey: runtime.scope.viewKey, scope: runtime.scope }
        : null),
  };
}

test('Android preserves workspace key and drafts across transient disconnects and reconnects cleanly to the same host', () => {
  const idController = new AbortController();
  const initial = EMPTY_REMOTE_STUDIO_STATE;

  // Signed in but never connected yet -> waiting state.
  const waiting = resolveRemoteStudioState(
    'android',
    makeSnapshot({ identitySignal: idController.signal, runtime: { status: 'connecting' } }),
    initial,
  );
  assert.equal(waiting.viewKey, null);
  assert.equal(waiting.connected, false);

  // Connected to primary PC binding-A on connection-1.
  const scope1 = makeScope('connection-1', 'binding-A', 7);
  const connected1 = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController.signal,
      runtime: { status: 'connected', scope: scope1, displayName: 'Home PC' },
    }),
    waiting,
  );
  assert.equal(connected1.connected, true);
  assert.equal(connected1.scope, scope1);
  assert.equal(connected1.viewKey, 'android:identity-1:acct-1:binding-A@7');
  assert.equal(connected1.viewKey.includes('connection-1'), false);

  // Transient disconnects ('disconnected', 'unavailable', 'recovering', 'connecting')
  // keep the exact same workspace key with connected=false so Studio stays mounted.
  let current = connected1;
  for (const status of ['disconnected', 'unavailable', 'recovering', 'connecting']) {
    current = resolveRemoteStudioState(
      'android',
      makeSnapshot({
        identitySignal: idController.signal,
        runtime: { status, displayName: 'Home PC' },
      }),
      current,
    );
    assert.equal(current.viewKey, connected1.viewKey, `viewKey must survive ${status}`);
    assert.equal(current.connected, false);
    assert.equal(current.scope, null);
  }

  // Reconnect to the SAME host with a new connection-2 scope keeps the exact same workspace key.
  const scope2 = makeScope('connection-2', 'binding-A', 7);
  const reconnected = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController.signal,
      runtime: { status: 'connected', scope: scope2, displayName: 'Home PC' },
    }),
    current,
  );
  assert.equal(reconnected.viewKey, connected1.viewKey);
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.scope, scope2);
});

test('Android changes workspace key on host switch and clears immediately on revocation or account change', () => {
  const idController1 = new AbortController();
  const scopeA = makeScope('connection-1', 'binding-A', 1);
  const connectedA = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController1.signal,
      runtime: { status: 'connected', scope: scopeA },
    }),
    EMPTY_REMOTE_STUDIO_STATE,
  );
  assert.equal(connectedA.viewKey, 'android:identity-1:acct-1:binding-A@1');

  // Reconnect to a DIFFERENT PC binding changes viewKey so Studio remounts cleanly.
  const scopeB = makeScope('connection-2', 'binding-B', 1);
  const connectedB = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController1.signal,
      runtime: { status: 'connected', scope: scopeB },
    }),
    connectedA,
  );
  assert.notEqual(connectedB.viewKey, connectedA.viewKey);
  assert.equal(connectedB.viewKey, 'android:identity-1:acct-1:binding-B@1');

  // Pending revocation clears immediately.
  const revoked = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController1.signal,
      runtime: { status: 'connected', scope: scopeB },
      pendingRevocation: true,
    }),
    connectedB,
  );
  assert.deepEqual(revoked, EMPTY_REMOTE_STUDIO_STATE);

  // A late listener may see only the latched decision, after the pending flag and issue are gone.
  const latched = resolveRemoteStudioState(
    'android',
    makeSnapshot({ identitySignal: idController1.signal, revoked: true }),
    connectedB,
  );
  assert.deepEqual(latched, EMPTY_REMOTE_STUDIO_STATE);

  // Switching identity while transiently disconnected clears immediately (no stale drafts across accounts).
  const disconnectedB = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController1.signal,
      runtime: { status: 'disconnected' },
    }),
    connectedB,
  );
  assert.equal(disconnectedB.viewKey, connectedB.viewKey);

  const idController2 = new AbortController();
  const switchedAccount = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identityViewKey: 'identity-2',
      accountId: 'acct-2',
      identitySignal: idController2.signal,
      runtime: { status: 'disconnected' },
    }),
    disconnectedB,
  );
  assert.deepEqual(switchedAccount, EMPTY_REMOTE_STUDIO_STATE);

  // Aborting the identity signal clears immediately.
  idController1.abort();
  const abortedIdentity = resolveRemoteStudioState(
    'android',
    makeSnapshot({
      identitySignal: idController1.signal,
      runtime: { status: 'disconnected' },
    }),
    disconnectedB,
  );
  assert.deepEqual(abortedIdentity, EMPTY_REMOTE_STUDIO_STATE);
});

test('Web keeps a retained view without a live scope and clears on loss of the view', () => {
  const idController = new AbortController();
  const scope1 = makeScope('connection-1', 'binding-A', 1);
  const connected = resolveRemoteStudioState(
    'web',
    makeSnapshot({
      identitySignal: idController.signal,
      runtime: { status: 'connected', scope: scope1 },
      webView: { viewKey: 'web-1-1', scope: scope1 },
    }),
    EMPTY_REMOTE_STUDIO_STATE,
  );
  assert.equal(connected.viewKey, 'web-1-1');
  assert.equal(connected.connected, true);

  const retained = resolveRemoteStudioState(
    'web',
    makeSnapshot({
      identitySignal: idController.signal,
      runtime: { status: 'recovering' },
      webView: { viewKey: 'web-1-1', scope: null },
    }),
    connected,
  );
  assert.equal(retained.viewKey, 'web-1-1');
  assert.equal(retained.connected, false);
  assert.equal(retained.scope, null);

  const cleared = resolveRemoteStudioState(
    'web',
    makeSnapshot({
      identitySignal: idController.signal,
      runtime: { status: 'disconnected' },
      webView: null,
    }),
    retained,
  );
  assert.deepEqual(cleared, EMPTY_REMOTE_STUDIO_STATE);
});

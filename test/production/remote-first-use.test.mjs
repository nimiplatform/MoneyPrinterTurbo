import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function createLoopbackTunnelFetch() {
  return async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const headers = {};
    if (init.headers) {
      for (const [key, value] of Object.entries(init.headers)) {
        if (value !== undefined) headers[key] = String(value);
      }
    }
    return await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          method: init.method ?? 'GET',
          headers,
          signal: init.signal,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            resolve(
              new Response(body, {
                status: res.statusCode ?? 500,
                headers: res.headers,
              }),
            );
          });
        },
      );
      req.on('error', reject);
      if (init.body !== undefined && init.body !== null) {
        req.write(typeof init.body === 'string' ? init.body : Buffer.from(init.body));
      }
      req.end();
    });
  };
}

const testRoot = path.resolve('.nimi/local/test/remote-first-use');
await mkdir(testRoot, { recursive: true });
await build({
  entryPoints: [
    'src/production/actions.ts',
    'src/production/types.ts',
    'src/shell/remote-production.ts',
    'src-electron/studio-tunnel.ts',
  ],
  outdir: testRoot,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outExtension: { '.js': '.mjs' },
});
const { creationDraft, readStudioSettings, rewriteScript, saveCreationDefaults, submitProductionBatch } = await import(
  pathToFileURL(path.join(testRoot, 'src/production/actions.mjs'))
);
const { defaultParams } = await import(
  pathToFileURL(path.join(testRoot, 'src/production/types.mjs'))
);
const { remoteProductionPlatform } = await import(
  pathToFileURL(path.join(testRoot, 'src/shell/remote-production.mjs'))
);
const { createStudioTunnelServer } = await import(
  pathToFileURL(path.join(testRoot, 'src-electron/studio-tunnel.mjs'))
);

test('pc-app-tunnel studio HTTP server handles first-use batch without overwriting creation defaults and blocks disallowed routes', async () => {
  let savedDefaults = { ...structuredClone(defaultParams), topic: 'PC 默认主题' };
  const created = [];
  let settingsSavedCount = 0;

  const stubController = {
    media: { paths: { scratchRoot: path.join(testRoot, 'scratch') } },
    async narrationPresets() {
      return [{ id: 'pc-voice', name: '演示音色' }];
    },
    async publicSettings() {
      return {
        params: structuredClone(savedDefaults),
        businessStatus: { pexels: false, pixabay: false, coverr: false, uploadPost: false },
      };
    },
    async saveSettings(scope, value) {
      assert.equal(scope, 'creation');
      settingsSavedCount += 1;
      savedDefaults = structuredClone(value);
      return { saved: true };
    },
    async studioSnapshot() {
      return {
        tasks: created.map((t) => ({ id: t.id, topic: t.params.topic, state: t.state })),
        nextCursor: null,
        taskCount: created.length,
        activeCount: 0,
        voiceRevision: '0',
        media: { available: true, missing: [] },
      };
    },
    async importMediaStream(meta, body) {
      let bytes = 0;
      for await (const chunk of body) bytes += chunk.byteLength;
      return {
        relativePath: 'imports/harbor.png',
        name: meta.name,
        mediaType: meta.mediaType,
        sizeBytes: bytes,
      };
    },
    async start(params) {
      const task = {
        id: '09dbe9c3-23c7-4350-830a-59a5753ddb3e',
        state: 'complete',
        params: structuredClone(params),
      };
      created.push(task);
      return { taskIds: [task.id] };
    },
    async readTask(id) {
      return created.find((t) => t.id === id);
    },
  };

  const server = await createStudioTunnelServer(stubController);
  try {
    const tunnelFetch = createLoopbackTunnelFetch();
    // Reject forbidden privileged paths and browser-originated CSRF headers.
    const forbiddenRoute = await tunnelFetch(`${server.baseUrl}/api/system/config`);
    assert.equal(forbiddenRoute.status, 403);
    const forbiddenOrigin = await tunnelFetch(`${server.baseUrl}/api/studio/settings`, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(forbiddenOrigin.status, 403);
    const forbiddenSecFetch = await tunnelFetch(`${server.baseUrl}/api/studio/settings`, {
      headers: { 'sec-fetch-mode': 'cors' },
    });
    assert.equal(forbiddenSecFetch.status, 403);

    const controller = new AbortController();
    const scope = {
      signal: controller.signal,
      viewKey: 'test-view',
      client: {
        ai: {
          scenario: {
            execute: async () => {
              throw new Error('unexpected AI call');
            },
          },
        },
      },
    };

    const remote = remoteProductionPlatform(scope, 'web', undefined, {
      baseUrl: server.baseUrl,
      fetchImpl: tunnelFetch,
    });
    const initialSettings = await remote.command('settings');
    assert.deepEqual(await remote.command('narration.presets'), [{ id: 'pc-voice', name: '演示音色' }]);
    assert.equal(initialSettings.params.topic, 'PC 默认主题');

    const uploaded = await remote.importMedia(
      new File([new Uint8Array([137, 80, 78, 71])], 'harbor.png', { type: 'image/png' }),
      'image/png',
    );
    assert.equal(uploaded.relativePath, 'imports/harbor.png');

    const draft = {
      ...structuredClone(initialSettings.params),
      topic: '海港晨光 · Web 首用',
      script: '清晨海风轻拂码头。',
      materials: [uploaded],
    };

    const started = await submitProductionBatch(remote.command, draft);
    assert.deepEqual(started.taskIds, ['09dbe9c3-23c7-4350-830a-59a5753ddb3e']);
    assert.equal(settingsSavedCount, 0);
    assert.equal(savedDefaults.topic, 'PC 默认主题');

    await saveCreationDefaults(remote.command, draft);
    assert.equal(settingsSavedCount, 1);
    assert.equal(savedDefaults.topic, '海港晨光 · Web 首用');
  } finally {
    await server.close();
  }
});

test('late first settings keep offline edits, including intentional clears and false values', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const oldScope = { signal: new AbortController().signal };
  const newScope = { signal: new AbortController().signal };
  let active = { scope: oldScope, script: '' };
  const oldRead = readStudioSettings(async () => first.promise, oldScope, () => active);
  active = null;
  const edits = { script: '在断线时写的内容', topic: '', terms: [], subtitle: false };
  active = { scope: newScope, script: edits.script };
  const newRead = readStudioSettings(async name => {
    assert.equal(name, 'settings');
    return second.promise;
  }, newScope, () => active);
  first.resolve({ params: { ...defaultParams, language: 'old' } });
  assert.equal(await oldRead, undefined);
  second.resolve({ params: {
    ...defaultParams, script: '来自电脑', topic: '原主题', terms: ['旧标签'],
    subtitle: true, language: 'en', clipDuration: 9,
  } });
  const saved = await newRead;
  const merged = creationDraft(saved.params, edits);
  assert.deepEqual(merged, { ...saved.params, ...edits });
  assert.equal(merged.clipDuration, 9);
  assert.equal(merged.language, 'en');
});

test('a rewrite only replaces its own unchanged script in the live scope', async () => {
  const params = { ...defaultParams, script: '原稿' };
  for (const event of ['edited', 'disconnected', 'reconnected', 'revoked', 'unchanged']) {
    const controller = new AbortController();
    const scope = { signal: controller.signal };
    let active = { scope, script: params.script };
    const response = Promise.withResolvers();
    const request = rewriteScript(async (name, payload) => {
      assert.equal(name, 'rewrite');
      assert.equal(payload.params.script, '原稿');
      return response.promise;
    }, params, scope, () => active);
    if (event === 'edited') active.script = '新的手写稿';
    if (event === 'disconnected') active = null;
    if (event === 'reconnected') active.scope = { signal: new AbortController().signal };
    if (event === 'revoked') controller.abort();
    response.resolve({ script: '改写稿' });
    assert.equal(await request, event === 'unchanged' ? '改写稿' : undefined, event);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const testRoot = path.resolve('.nimi/local/test/cancel-safety');
const scratchRoot = path.join(testRoot, 'scratch');
await mkdir(scratchRoot, { recursive: true });

await build({
  entryPoints: ['src-electron/production-controller.ts', 'src/production/types.ts'],
  outdir: testRoot,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outExtension: { '.js': '.mjs' },
});

const { ProductionController } = await import(
  pathToFileURL(path.join(testRoot, 'src-electron/production-controller.mjs'))
);
const { defaultParams } = await import(
  pathToFileURL(path.join(testRoot, 'src/production/types.mjs'))
);

async function waitForTaskTerminal(controller, taskId) {
  for (let i = 0; i < 120; i++) {
    const task = await controller.readTask(taskId);
    if (['complete', 'failed', 'paused', 'stopped'].includes(task.state)) return task;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for task ${taskId}`);
}

function createHarness(options = {}) {
  const jsonStore = new Map();
  const assetStore = new Map();
  let mediaStopCalls = 0;

  const services = {
    aiConfig: {
      async listOptions() {
        return { kind: 'preset-voices', options: [] };
      },
      async get() {
        return { revision: 'rev-1', effectiveSelections: [] };
      },
    },
    ai: {
      scenario: {
        async execute() {
          throw new Error('Unexpected scenario execute');
        },
      },
      scenarioJobs: {
        async submit() {
          throw new Error('Unexpected job submit');
        },
        async get() {
          throw new Error('Unexpected job get');
        },
        async cancel(jobId) {
          if (options.onJobCancel) return options.onJobCancel(jobId);
          return { job: { jobId, status: 'canceled' } };
        },
      },
      artifacts: {
        async uploadStream() {
          throw new Error('Unexpected artifact upload');
        },
      },
    },
    storage: {
      async readJson(relativePath) {
        if (!jsonStore.has(relativePath)) throw new Error(`NOT_FOUND: ${relativePath}`);
        return { value: structuredClone(jsonStore.get(relativePath)) };
      },
      async writeJson(relativePath, value) {
        if (options.onWriteJson) await options.onWriteJson(relativePath, value);
        jsonStore.set(relativePath, structuredClone(value));
      },
      assets: {
        async adoptArtifact() {
          throw new Error('Unexpected adoptArtifact');
        },
        async write({ relativePath, body }) {
          if (options.onAssetWriteStart) await options.onAssetWriteStart(relativePath);
          let bytes;
          if (body instanceof Uint8Array) {
            bytes = body;
          } else {
            const chunks = [];
            for await (const chunk of body) {
              if (options.onAssetWriteChunk) await options.onAssetWriteChunk(relativePath);
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            bytes = new Uint8Array(Buffer.concat(chunks));
          }
          assetStore.set(relativePath, bytes);
          return { relativePath, sizeBytes: bytes.byteLength };
        },
        async read({ relativePath }) {
          const bytes = assetStore.get(relativePath);
          if (!bytes) throw new Error(`NOT_FOUND: ${relativePath}`);
          return {
            body: (async function* () {
              yield bytes;
            })(),
          };
        },
      },
    },
  };

  const media = {
    paths: { scratchRoot },
    availability() {
      return { available: true, missing: [] };
    },
    async stop() {
      mediaStopCalls += 1;
    },
    async dispose() {
      mediaStopCalls += 1;
    },
    async call(action, payload, signal) {
      if (options.onMediaCall) return options.onMediaCall(action, payload, signal);
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      if (action === 'render') {
        const combinedDest = path.join(scratchRoot, payload.combined);
        const outputDest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(outputDest), { recursive: true });
        await writeFile(combinedDest, Buffer.alloc(128 * 1024, 0x43));
        await writeFile(outputDest, Buffer.alloc(128 * 1024, 0x46));
        return {
          combined: payload.combined,
          video: payload.output,
          probe: { duration: 2, width: 1080, height: 1920, audio: true },
          musicMixed: true,
        };
      }
      throw new Error(`Unexpected media action: ${action}`);
    },
  };

  return {
    controller: new ProductionController(services, media),
    jsonStore,
    assetStore,
    get mediaStopCalls() {
      return mediaStopCalls;
    },
  };
}

const localImage = {
  relativePath: 'imports/frame.png',
  name: 'frame.png',
  mediaType: 'image/png',
  sizeBytes: 4,
};

test('canceling an in-flight render stops cleanly without fake complete status or corrupting existing output', async () => {
  const renderEntered = Promise.withResolvers();
  const releaseRender = Promise.withResolvers();
  const persistedStates = [];

  const harness = createHarness({
    onWriteJson(relativePath, value) {
      if (relativePath.startsWith('production/tasks/')) {
        persistedStates.push({ state: value.state, progress: value.progress, error: value.error || '' });
      }
    },
    async onMediaCall(action, payload, signal) {
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      if (action === 'render') {
        renderEntered.resolve();
        await releaseRender.promise;
        signal?.throwIfAborted();
        throw new Error('render should have aborted');
      }
      throw new Error(`Unexpected action ${action}`);
    },
  });

  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  try {
    const { taskIds: [taskId] } = await harness.controller.start({
      ...structuredClone(defaultParams),
      topic: '取消渲染保护',
      script: '海风吹过灯塔。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'none',
      silentDuration: 2,
      subtitle: false,
      stopAt: 'video',
    });

    await renderEntered.promise;
    // Simulate a pre-existing final output file on storage before cancel completes.
    const existingOutputPath = `tasks/${taskId}/final.mp4`;
    const originalBytes = new TextEncoder().encode('ORIGINAL_VALID_MP4');
    harness.assetStore.set(existingOutputPath, originalBytes);

    const cancelResult = await harness.controller.cancel(taskId);
    assert.equal(cancelResult.schedulingStopped, true);
    assert.equal(cancelResult.mediaStopping, true);

    releaseRender.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const task = await harness.controller.readTask(taskId);
    assert.equal(task.state, 'stopped');
    assert.notEqual(task.progress, 100);
    assert.ok(
      persistedStates.every((entry) => entry.state !== 'complete' && entry.progress !== 100),
      'canceled render must never persist complete status or 100% progress',
    );
    assert.deepEqual(
      harness.assetStore.get(existingOutputPath),
      originalBytes,
      'canceled render must not overwrite or corrupt existing output',
    );
  } finally {
    await harness.controller.close();
  }
});

test('canceling mid-stream while persisting final.mp4 aborts the write and keeps existing output intact', async () => {
  const chunkEntered = Promise.withResolvers();
  const releaseChunk = Promise.withResolvers();
  let paused = false;

  const harness = createHarness({
    async onAssetWriteChunk(relativePath) {
      if (relativePath.endsWith('/final.mp4') && !paused) {
        paused = true;
        chunkEntered.resolve();
        await releaseChunk.promise;
      }
    },
  });

  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  try {
    const { taskIds: [taskId] } = await harness.controller.start({
      ...structuredClone(defaultParams),
      topic: '流式落盘取消',
      script: '清晨海浪。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'none',
      silentDuration: 2,
      subtitle: false,
      stopAt: 'video',
    });

    await chunkEntered.promise;
    const existingOutputPath = `tasks/${taskId}/final.mp4`;
    const originalBytes = new TextEncoder().encode('EXISTING_FINAL_MP4');
    harness.assetStore.set(existingOutputPath, originalBytes);

    await harness.controller.cancel(taskId);
    releaseChunk.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const task = await harness.controller.readTask(taskId);
    assert.equal(task.state, 'stopped');
    assert.notEqual(task.progress, 100);
    assert.deepEqual(
      harness.assetStore.get(existingOutputPath),
      originalBytes,
      'aborting consumeFile mid-stream must not overwrite existing final.mp4',
    );
    assert.ok(!task.artifacts.some((a) => a.name === 'final.mp4'));
  } finally {
    await harness.controller.close();
  }
});

test('canceling an already completed task preserves its complete state and output', async () => {
  const harness = createHarness();
  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  try {
    const { taskIds: [taskId] } = await harness.controller.start({
      ...structuredClone(defaultParams),
      topic: '已完成保护',
      script: '灯塔。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'none',
      silentDuration: 2,
      subtitle: false,
      stopAt: 'video',
    });
    const completed = await waitForTaskTerminal(harness.controller, taskId);
    assert.equal(completed.state, 'complete', completed.error);
    assert.equal(completed.progress, 100);

    const result = await harness.controller.cancel(taskId);
    assert.equal(result.alreadyTerminal, true);
    assert.equal(result.state, 'complete');

    const after = await harness.controller.readTask(taskId);
    assert.equal(after.state, 'complete');
    assert.equal(after.progress, 100);
    assert.ok(after.artifacts.some((a) => a.name === 'final.mp4'));
  } finally {
    await harness.controller.close();
  }
});

test('resume after cancel waits for unwinding render and does not clobber unconfirmed job cancellation errors', async () => {
  const renderEntered = Promise.withResolvers();
  const releaseRender = Promise.withResolvers();
  let renderAttempts = 0;

  const harness = createHarness({
    async onJobCancel() {
      throw new Error('runtime cancel unreachable');
    },
    async onMediaCall(action, payload, signal) {
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      if (action === 'render') {
        renderAttempts += 1;
        if (renderAttempts === 1) {
          renderEntered.resolve();
          await releaseRender.promise;
          signal?.throwIfAborted();
        }
        const combinedDest = path.join(scratchRoot, payload.combined);
        const outputDest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(outputDest), { recursive: true });
        await writeFile(combinedDest, Buffer.from('COMBINED_MP4'));
        await writeFile(outputDest, Buffer.from('FINAL_MP4'));
        return {
          combined: payload.combined,
          video: payload.output,
          probe: { duration: 2, width: 1080, height: 1920, audio: true },
          musicMixed: true,
        };
      }
      throw new Error(`Unexpected action ${action}`);
    },
  });

  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  try {
    const { taskIds: [taskId] } = await harness.controller.start({
      ...structuredClone(defaultParams),
      topic: '停止后恢复',
      script: '山谷微风。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'none',
      silentDuration: 2,
      subtitle: false,
      stopAt: 'video',
    });
    await renderEntered.promise;
    // Attach an unconsumed known job to verify cancel's warning survives late unwind.
    const liveTask = harness.controller.tasks.get(taskId);
    liveTask.jobs.push({ stage: 'music', type: 'music-generate', state: 'known', id: 'job-99' });

    await harness.controller.cancel(taskId);
    releaseRender.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const stopped = await harness.controller.readTask(taskId);
    assert.equal(stopped.state, 'stopped');
    assert.match(stopped.error, /部分 Runtime Job 的取消未确认/);

    // Remove the synthetic job and verify explicit resume completes cleanly.
    liveTask.jobs.length = 0;
    await harness.controller.resume(taskId);
    const done = await waitForTaskTerminal(harness.controller, taskId);
    assert.equal(done.state, 'complete', done.error);
    assert.equal(renderAttempts, 2);
  } finally {
    await harness.controller.close();
  }
});

test('session invalidation unconditionally aborts active renders, stops media runtime, and blocks post-invalidation writes', async () => {
  const renderEntered = Promise.withResolvers();
  let renderAborted = false;

  const harness = createHarness({
    async onMediaCall(action, payload, signal) {
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      if (action === 'render') {
        renderEntered.resolve();
        await new Promise((resolve) => {
          signal?.addEventListener('abort', () => {
            renderAborted = true;
            resolve();
          }, { once: true });
        });
        signal?.throwIfAborted();
      }
      throw new Error(`Unexpected action ${action}`);
    },
  });

  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  const { taskIds: [taskId] } = await harness.controller.start({
    ...structuredClone(defaultParams),
    topic: '会话失效中断',
    script: '夜雨。',
    materialSource: 'local',
    materials: [localImage],
    narration: 'none',
    silentDuration: 2,
    subtitle: false,
    stopAt: 'video',
  });

  await renderEntered.promise;
  await harness.controller.close();
  assert.equal(renderAborted, true);
  assert.ok(harness.mediaStopCalls >= 1);
  await assert.rejects(() => harness.controller.readTask(taskId), /会话已失效/);
  await assert.rejects(() => harness.controller.cancel(taskId), /会话已失效/);
});

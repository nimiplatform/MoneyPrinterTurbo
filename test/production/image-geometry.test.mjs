import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const testRoot = path.resolve('.nimi/local/test/image-geometry');
const scratchRoot = path.join(testRoot, 'scratch');
await mkdir(scratchRoot, { recursive: true });

await build({
  entryPoints: [
    'src/production/slot-config.ts',
    'src/production/types.ts',
    'src-electron/production-controller.ts',
  ],
  outdir: testRoot,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outExtension: { '.js': '.mjs' },
});

const { resolveImageGeometry } = await import(
  pathToFileURL(path.join(testRoot, 'src/production/slot-config.mjs'))
);
const { defaultParams } = await import(
  pathToFileURL(path.join(testRoot, 'src/production/types.mjs'))
);
const { ProductionController } = await import(
  pathToFileURL(path.join(testRoot, 'src-electron/production-controller.mjs'))
);

function localImageSnapshot(capabilityProfile) {
  return {
    revision: 'img-local-1',
    effectiveSelections: [
      {
        capabilityContract: 'image.generate',
        state: 'ready',
        resource: {
          oneofKind: 'local',
          local: {
            loadoutRef: 'sd-local',
            ...(capabilityProfile ? { capabilityProfile } : {}),
          },
        },
      },
    ],
  };
}

function cloudImageSnapshot(capabilityProfile) {
  return {
    revision: 'img-cloud-1',
    effectiveSelections: [
      {
        capabilityContract: 'image.generate',
        state: 'ready',
        resource: {
          oneofKind: 'cloud',
          cloud: {
            target: {
              connectorRef: 'conn-1',
              target: { provider: 'gemini', modelId: 'image-model' },
              capabilityProfile,
            },
          },
        },
      },
    ],
  };
}

async function waitForTaskTerminal(controller, taskId) {
  for (let i = 0; i < 100; i++) {
    const task = await controller.readTask(taskId);
    if (['complete', 'failed', 'paused', 'stopped'].includes(task.state)) return task;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for task ${taskId}`);
}

test('resolveImageGeometry adapts aspect ratio for local SD, cloud aspect-ratio models, and pixel-size models', () => {
  const localSd = localImageSnapshot({
    detail: {
      oneofKind: 'image',
      image: { supportedSizes: [], supportedAspectRatios: [] },
    },
  });
  assert.deepEqual(resolveImageGeometry(localSd, '9:16'), { size: '768x1344', aspectRatio: '' });
  assert.deepEqual(resolveImageGeometry(localSd, '16:9'), { size: '1344x768', aspectRatio: '' });
  assert.deepEqual(resolveImageGeometry(localSd, '1:1'), { size: '1024x1024', aspectRatio: '' });

  const cloudGemini = cloudImageSnapshot({
    detail: {
      oneofKind: 'image',
      image: {
        supportedSizes: ['1K', '2K', '4K'],
        supportedAspectRatios: ['1:1', '16:9', '9:16'],
      },
    },
  });
  assert.deepEqual(resolveImageGeometry(cloudGemini, '9:16'), { size: '', aspectRatio: '9:16' });
  assert.deepEqual(resolveImageGeometry(cloudGemini, '16:9'), { size: '', aspectRatio: '16:9' });
  assert.deepEqual(resolveImageGeometry(cloudGemini, '1:1'), { size: '', aspectRatio: '1:1' });

  const cloudPixel = cloudImageSnapshot({
    detail: {
      oneofKind: 'image',
      image: {
        supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
        supportedAspectRatios: [],
      },
    },
  });
  assert.deepEqual(resolveImageGeometry(cloudPixel, '9:16'), { size: '1024x1536', aspectRatio: '' });
  assert.deepEqual(resolveImageGeometry(cloudPixel, '16:9'), { size: '1536x1024', aspectRatio: '' });
  assert.deepEqual(resolveImageGeometry(cloudPixel, '1:1'), { size: '1024x1024', aspectRatio: '' });
});

test('ProductionController submits SD-compatible size without aspectRatio for local SD and aspectRatio without size for cloud Gemini', async () => {
  const jsonStore = new Map();
  const assetStore = new Map();
  const submittedSpecs = [];
  let imageSnapshot = localImageSnapshot({
    detail: {
      oneofKind: 'image',
      image: { supportedSizes: [], supportedAspectRatios: [] },
    },
  });

  const services = {
    aiConfig: {
      async listOptions() {
        return { kind: 'preset-voices', options: [] };
      },
      async get({ slotId }) {
        assert.equal(slotId, 'image');
        return structuredClone(imageSnapshot);
      },
    },
    ai: {
      scenario: {
        async execute() {
          throw new Error('Unexpected text scenario execution');
        },
      },
      scenarioJobs: {
        async submit(spec) {
          submittedSpecs.push(spec);
          return {
            job: {
              jobId: `job-${submittedSpecs.length}`,
              status: 'completed',
              artifacts: [{ artifactId: `art-${submittedSpecs.length}`, mimeType: 'image/png' }],
            },
          };
        },
        async get(jobId) {
          return { job: { jobId, status: 'completed', artifacts: [] } };
        },
        async cancel(jobId) {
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
        jsonStore.set(relativePath, structuredClone(value));
      },
      assets: {
        async adoptArtifact({ artifactId, relativePath }) {
          const bytes = new TextEncoder().encode(`PNG:${artifactId}`);
          assetStore.set(relativePath, bytes);
          return { relativePath, sizeBytes: bytes.byteLength };
        },
        async write({ relativePath, body }) {
          const bytes = body instanceof Uint8Array ? body : new Uint8Array(Buffer.from('FILE'));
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
    async stop() {},
    async dispose() {},
    async call(action, payload) {
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      throw new Error(`Unexpected media action: ${action}`);
    },
  };

  const controller = new ProductionController(services, media);
  try {
    const localRun = await controller.start({
      ...structuredClone(defaultParams),
      topic: '城市夜景',
      script: '霓虹闪烁。',
      terms: ['neon city'],
      materialSource: 'ai-image',
      aspect: '9:16',
      narration: 'none',
      subtitle: false,
      stopAt: 'materials',
    });
    const localDone = await waitForTaskTerminal(controller, localRun.taskIds[0]);
    assert.equal(localDone.state, 'complete', localDone.error);
    assert.equal(submittedSpecs[0].size, '768x1344');
    assert.equal(submittedSpecs[0].aspectRatio, '');
    assert.equal(submittedSpecs[0].quality, '');
    assert.equal(submittedSpecs[0].style, '');

    imageSnapshot = cloudImageSnapshot({
      detail: {
        oneofKind: 'image',
        image: {
          supportedSizes: ['1K', '2K', '4K'],
          supportedAspectRatios: ['1:1', '16:9', '9:16'],
        },
      },
    });
    const cloudRun = await controller.start({
      ...structuredClone(defaultParams),
      topic: '海岸日出',
      script: '海面微光。',
      terms: ['sunrise coast'],
      materialSource: 'ai-image',
      aspect: '16:9',
      narration: 'none',
      subtitle: false,
      stopAt: 'materials',
    });
    const cloudDone = await waitForTaskTerminal(controller, cloudRun.taskIds[0]);
    assert.equal(cloudDone.state, 'complete', cloudDone.error);
    assert.equal(submittedSpecs[1].size, '');
    assert.equal(submittedSpecs[1].aspectRatio, '16:9');
    assert.equal(submittedSpecs[1].quality, '');
    assert.equal(submittedSpecs[1].style, '');
  } finally {
    await controller.close();
  }
});

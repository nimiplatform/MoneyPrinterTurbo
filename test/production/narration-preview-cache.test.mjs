import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const testRoot = path.resolve('.nimi/local/test/narration-preview-cache');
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

function createSnapshot(revision, capabilityContract, loadoutRef) {
  return {
    revision,
    effectiveSelections: [
      {
        capabilityContract,
        state: 'ready',
        resource: {
          oneofKind: 'local',
          local: {
            loadoutRef,
          },
        },
      },
    ],
  };
}

async function waitForTaskTerminal(controller, taskId) {
  for (let i = 0; i < 100; i++) {
    const task = await controller.readTask(taskId);
    if (['complete', 'failed', 'paused', 'stopped'].includes(task.state)) {
      return task;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for task ${taskId}`);
}

function createHarness(options = {}) {
  const jsonStore = new Map();
  const assetStore = new Map();
  const aiConfigCalls = [];
  const submittedJobs = [];
  let jobCounter = 0;

  let mainSnapshot = createSnapshot('main-rev-1', 'text.generate', 'local-llm-v1');
  let narrationSnapshot = createSnapshot('narr-rev-1', 'audio.synthesize', 'local-tts-voice-a');

  const services = {
    aiConfig: {
      async listOptions(request) {
        assert.deepEqual(request, { kind: 'preset-voices', slotId: 'narration' });
        return { kind: 'preset-voices', options: [{ voiceId: 'v1', name: 'First', detail: 'private' }] };
      },
      async get(options) {
        const slotId = options?.slotId ?? 'main';
        aiConfigCalls.push(options?.slotId ?? null);
        if (slotId === 'narration') return structuredClone(narrationSnapshot);
        if (slotId === 'subtitle') return createSnapshot('sub-1', 'audio.transcribe', 'stt-1');
        return structuredClone(mainSnapshot);
      },
    },
    ai: {
      scenario: {
        async execute() {
          throw new Error('Unexpected text scenario execution');
        },
      },
      scenarioJobs: {
        async submit(spec, options) {
          jobCounter += 1;
          const jobId = `job-${jobCounter}`;
          submittedJobs.push({ jobId, spec, options });
          if (spec.type === 'speech-transcribe') {
            return {
              job: {
                jobId,
                status: 'completed',
                artifacts: [],
                transcription: {
                  status: 'transcribed',
                  text: '清晨的街道。',
                  words: [{ text: '清晨的街道。', startSeconds: 0, endSeconds: 1.5 }],
                },
              },
            };
          }
          return {
            job: {
              jobId,
              status: 'completed',
              artifacts: [
                {
                  artifactId: `artifact-${jobCounter}`,
                  mimeType: 'audio/wav',
                  durationMs: 2500,
                },
              ],
            },
          };
        },
        async get(jobId) {
          return {
            job: {
              jobId,
              status: 'completed',
              artifacts: [
                {
                  artifactId: `artifact-${jobId}`,
                  mimeType: 'audio/wav',
                  durationMs: 2500,
                },
              ],
            },
          };
        },
        async cancel(jobId) {
          return { job: { jobId, status: 'canceled' } };
        },
      },
      artifacts: {
        async uploadStream({ body, mimeType, signal }) {
          if (options.allowArtifactUpload) {
            assert.equal(mimeType, 'audio/wav');
            assert.deepEqual(Buffer.from(body), Buffer.from('STT_CHUNK_WAV'));
            assert.ok(signal instanceof AbortSignal);
            signal.throwIfAborted();
            return { artifactId: `uploaded-${++jobCounter}` };
          }
          throw new Error('Unexpected artifact upload');
        },
      },
    },
    storage: {
      async readJson(relativePath) {
        if (!jsonStore.has(relativePath)) {
          const err = new Error(`NOT_FOUND: ${relativePath}`);
          throw err;
        }
        return { value: structuredClone(jsonStore.get(relativePath)) };
      },
      async writeJson(relativePath, value) {
        jsonStore.set(relativePath, structuredClone(value));
      },
      assets: {
        async adoptArtifact({ artifactId, relativePath }) {
          const bytes = new TextEncoder().encode(`WAV:${artifactId}`);
          assetStore.set(relativePath, bytes);
          return { relativePath, sizeBytes: bytes.byteLength };
        },
        async write({ relativePath, body }) {
          if (options.onAssetWrite) await options.onAssetWrite(relativePath);
          let bytes;
          if (body instanceof Uint8Array) {
            bytes = body;
          } else {
            const chunks = [];
            for await (const chunk of body) {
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
    async stop() {},
    async dispose() {},
    async call(action, payload) {
      if (options.onMediaCall) await options.onMediaCall(action, payload);
      if (action === 'probe') {
        return { duration: 2.5 };
      }
      if (action === 'split-audio') {
        const chunkFile = `${payload.prefix}-0.wav`;
        const dest = path.join(scratchRoot, chunkFile);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('STT_CHUNK_WAV'));
        return { chunks: Array.from({ length: options.chunkCount || 1 }, (_, i) => ({ file: chunkFile, offset: i * 2 })) };
      }
      if (action === 'prepare-audio') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from(`PREPARED:${payload.file}`));
        return { duration: 2.5 };
      }
      if (action === 'silence') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('SILENCE_WAV'));
        return { duration: payload.duration };
      }
      if (action === 'render') {
        const dest = path.join(scratchRoot, payload.output);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, Buffer.from('RENDERED_MP4'));
        return { duration: 5, width: 1080, height: 1920 };
      }
      throw new Error(`Unexpected media action: ${action}`);
    },
  };

  return {
    controller: new ProductionController(services, media),
    aiConfigCalls,
    submittedJobs,
    setMainSnapshot(next) {
      mainSnapshot = next;
    },
    setNarrationSnapshot(next) {
      narrationSnapshot = next;
    },
  };
}

test('changing the narration slot invalidates preview key and prevents stale audio reuse while main slot changes do not', async () => {
  const harness = createHarness();
  const script = '海风吹过灯塔，晨光慢慢亮起。';
  const baseParams = {
    ...structuredClone(defaultParams),
    topic: '灯塔晨光',
    script,
    narration: 'auto',
    subtitle: false,
    stopAt: 'audio',
  };

  try {
    // 1. Preview reads the `narration` slot specifically (not bare `main`).
    const previewA = await harness.controller.preview(baseParams, script);
    assert.equal(previewA.fullScript, true);
    assert.equal(harness.submittedJobs.length, 1);
    assert.equal(harness.submittedJobs[0].options.selection.slotId, 'narration');
    assert.ok(harness.aiConfigCalls.includes('narration'));
    assert.ok(!harness.aiConfigCalls.includes(null), 'beginPreview must not call bare aiConfig.get()');

    // 2. Changing only `main` slot while keeping `narration` unchanged still allows valid preview reuse.
    harness.setMainSnapshot(createSnapshot('main-rev-2', 'text.generate', 'local-llm-v2'));
    const reusedRun = await harness.controller.start({
      ...baseParams,
      preview: previewA.asset,
      previewKey: previewA.key,
    });
    const reusedTask = await waitForTaskTerminal(harness.controller, reusedRun.taskIds[0]);
    assert.equal(reusedTask.state, 'complete', reusedTask.error);
    assert.equal(
      harness.submittedJobs.length,
      1,
      'unchanged narration slot should reuse preview without submitting another speech-synthesize job',
    );

    // 3. Changing `narration` slot (while `main` stays unchanged) invalidates the preview key
    //    and forces fresh synthesis instead of reusing stale preview audio.
    harness.setNarrationSnapshot(
      createSnapshot('narr-rev-2', 'audio.synthesize', 'local-tts-voice-b'),
    );
    const staleRun = await harness.controller.start({
      ...baseParams,
      preview: previewA.asset,
      previewKey: previewA.key,
    });
    const staleTask = await waitForTaskTerminal(harness.controller, staleRun.taskIds[0]);
    assert.equal(staleTask.state, 'complete', staleTask.error);
    assert.equal(
      harness.submittedJobs.length,
      2,
      'changed narration slot must invalidate stale preview audio and submit a new synthesis job',
    );
    assert.equal(harness.submittedJobs[1].spec.type, 'speech-synthesize');
    assert.equal(harness.submittedJobs[1].options.selection.slotId, 'narration');

    // 4. Re-previewing under the new `narration` slot produces a distinct preview key.
    const previewB = await harness.controller.preview(baseParams, script);
    assert.notEqual(
      previewB.key,
      previewA.key,
      'preview key must change when the narration slot changes',
    );
  } finally {
    await harness.controller.close();
  }
});

test('resume allows narration slot changes for stopAt=terms and narration=none, while blocking stopAt=video with narration=auto', async () => {
  let writeEntered = null;
  let releaseWrite = null;
  const armPauseOnNextWrite = () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    writeEntered = entered;
    releaseWrite = release;
    return { entered: entered.promise, release: release.resolve };
  };

  const harness = createHarness({
    async onAssetWrite(relativePath) {
      if (relativePath.endsWith('/script.txt') && writeEntered && releaseWrite) {
        const entered = writeEntered;
        const release = releaseWrite;
        writeEntered = null;
        releaseWrite = null;
        entered.resolve();
        await release.promise;
      }
    },
  });

  const localImage = {
    relativePath: 'imports/frame.png',
    name: 'frame.png',
    mediaType: 'image/png',
    sizeBytes: 4,
  };
  await harness.controller.services.storage.assets.write({
    relativePath: localImage.relativePath,
    body: new Uint8Array([137, 80, 78, 71]),
  });

  const startCancelAndWait = async (params) => {
    const gate = armPauseOnNextWrite();
    const { taskIds } = await harness.controller.start(params);
    const taskId = taskIds[0];
    await gate.entered;
    await harness.controller.cancel(taskId);
    gate.release();
    const stopped = await waitForTaskTerminal(harness.controller, taskId);
    assert.equal(stopped.state, 'stopped');
    return taskId;
  };

  try {
    // 1. stopAt: 'terms' does not reach audio stage -> changing narration slot still allows resume.
    const termsId = await startCancelAndWait({
      ...structuredClone(defaultParams),
      topic: '灯塔晨光',
      script: '海风吹过灯塔。',
      materialSource: 'local',
      narration: 'auto',
      subtitle: false,
      stopAt: 'terms',
    });
    harness.setNarrationSnapshot(
      createSnapshot('narr-rev-terms', 'audio.synthesize', 'local-tts-voice-b'),
    );
    const termsResumed = await harness.controller.resume(termsId);
    assert.deepEqual(termsResumed, { queued: true });
    const termsDone = await waitForTaskTerminal(harness.controller, termsId);
    assert.equal(termsDone.state, 'complete', termsDone.error);

    // 2. stopAt: 'video', narration: 'none' does not synthesize narration -> changing narration slot still allows resume.
    const silentId = await startCancelAndWait({
      ...structuredClone(defaultParams),
      topic: '静默风景',
      script: '海浪拍打礁石。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'none',
      subtitle: false,
      stopAt: 'video',
    });
    harness.setNarrationSnapshot(
      createSnapshot('narr-rev-silent', 'audio.synthesize', 'local-tts-voice-c'),
    );
    const silentResumed = await harness.controller.resume(silentId);
    assert.deepEqual(silentResumed, { queued: true });
    await harness.controller.cancel(silentId);

    // 3. stopAt: 'video', narration: 'auto' uses narration slot -> changing narration slot blocks resume.
    const autoId = await startCancelAndWait({
      ...structuredClone(defaultParams),
      topic: '自动旁白',
      script: '清晨的街道。',
      materialSource: 'local',
      materials: [localImage],
      narration: 'auto',
      subtitle: false,
      stopAt: 'video',
    });
    harness.setNarrationSnapshot(
      createSnapshot('narr-rev-auto', 'audio.synthesize', 'local-tts-voice-d'),
    );
    await assert.rejects(() => harness.controller.resume(autoId), /AI 配置已改变/);
  } finally {
    await harness.controller.close();
  }
});

test('resume allows auto-narration tasks that already saved audio to continue from subtitle stage after narration slot changes', async () => {
  const splitEntered = Promise.withResolvers();
  const releaseSplit = Promise.withResolvers();
  let splitPauseArmed = true;

  const harness = createHarness({
    allowArtifactUpload: true,
    async onMediaCall(action) {
      if (action === 'split-audio' && splitPauseArmed) {
        splitPauseArmed = false;
        splitEntered.resolve();
        await releaseSplit.promise;
      }
    },
  });

  try {
    const { taskIds } = await harness.controller.start({
      ...structuredClone(defaultParams),
      topic: '字幕续跑',
      script: '清晨的街道。',
      materialSource: 'local',
      narration: 'auto',
      subtitle: true,
      stopAt: 'subtitle',
    });
    const taskId = taskIds[0];

    await splitEntered.promise;
    await harness.controller.cancel(taskId);
    releaseSplit.resolve();

    const stopped = await waitForTaskTerminal(harness.controller, taskId);
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.stage, 'subtitle');
    assert.ok(stopped.audio, 'audio must already be saved before stopping in subtitle stage');
    const speechJobsBeforeResume = harness.submittedJobs.filter(
      (job) => job.spec.type === 'speech-synthesize',
    ).length;
    assert.equal(speechJobsBeforeResume, 1);

    // Changing the narration slot after t.audio is saved must NOT block resume.
    harness.setNarrationSnapshot(
      createSnapshot('narr-rev-after-audio', 'audio.synthesize', 'local-tts-voice-e'),
    );
    const resumed = await harness.controller.resume(taskId);
    assert.deepEqual(resumed, { queued: true });

    const done = await waitForTaskTerminal(harness.controller, taskId);
    assert.equal(done.state, 'complete', done.error);
    assert.ok(done.cues.length > 0, 'subtitle cues should be generated on resume');
    assert.equal(
      harness.submittedJobs.filter((job) => job.spec.type === 'speech-synthesize').length,
      1,
      'resuming with saved t.audio must reuse saved audio without re-synthesizing',
    );
  } finally {
    await harness.controller.close();
  }
});

test('a supplied script can be saved without looking up unrelated AI models', async () => {
  const harness = createHarness();
  try {
    const { taskIds } = await harness.controller.start({
      ...structuredClone(defaultParams),
      script: '手写脚本。',
      stopAt: 'script',
    });
    const done = await waitForTaskTerminal(harness.controller, taskIds[0]);
    assert.equal(done.state, 'complete', done.error);
    assert.equal(done.script, '手写脚本。');
    assert.deepEqual(harness.aiConfigCalls, []);
    assert.deepEqual(harness.submittedJobs, []);
  } finally {
    await harness.controller.close();
  }
});

test('narration presets expose only the production voice name and id', async () => {
  const harness = createHarness();
  try {
    assert.deepEqual(await harness.controller.narrationPresets(), [{ id: 'v1', name: 'First' }]);
  } finally {
    await harness.controller.close();
  }
});

test('a local loadout change between subtitle chunks pauses only new submissions', async () => {
  const harness = createHarness({ allowArtifactUpload: true, chunkCount: 2 });
  const { controller, submittedJobs } = harness;
  try {
    const subtitle = createSnapshot('sub-1', 'audio.transcribe', 'stt-1');
    subtitle.effectiveSelections[0].localLoadoutRevision = 'version-a';
    const get = controller.services.aiConfig.get;
    controller.services.aiConfig.get = async query => query.slotId === 'subtitle' ? structuredClone(subtitle) : get(query);
    const submit = controller.services.ai.scenarioJobs.submit;
    let original;
    controller.services.ai.scenarioJobs.submit = async (spec, options) => {
      const result = await submit(spec, options);
      if (spec.type === 'speech-transcribe' && !original) {
        original = result;
        subtitle.effectiveSelections[0].localLoadoutRevision = 'version-b';
      }
      return result;
    };
    const { taskIds: [id] } = await controller.start({
      ...structuredClone(defaultParams), script: '清晨的街道。', narration: 'auto', subtitle: true, stopAt: 'subtitle',
    });
    const task = await waitForTaskTerminal(controller, id);
    assert.equal(task.state, 'paused', task.error);
    assert.equal(submittedJobs.length, 2);
    assert.deepEqual(submittedJobs[1].options.selection, {
      slotId: 'subtitle', expectedRevision: 'sub-1', expectedLocalLoadoutRef: 'stt-1', expectedLocalLoadoutRevision: 'version-a',
    });
    const reads = [];
    controller.services.ai.scenarioJobs.get = async id => { reads.push(id); return original; };
    await controller.resume(id);
    assert.equal((await waitForTaskTerminal(controller, id)).state, 'paused');
    assert.deepEqual(reads, [original.job.jobId]);
    assert.equal(submittedJobs.length, 2);
    subtitle.effectiveSelections[0].localLoadoutRevision = 'version-a';
    await controller.resume(id);
    const done = await waitForTaskTerminal(controller, id);
    assert.equal(done.state, 'complete', done.error);
    assert.equal(done.words.length, 2);
    assert.equal(submittedJobs.length, 3);
    assert.deepEqual(submittedJobs[2].options.selection, submittedJobs[1].options.selection);
  } finally { await controller.close(); }
});

test('the preview key binds the voice creation resource only when a reference needs it', async () => {
  const { controller, submittedJobs } = createHarness({ allowArtifactUpload: true });
  try {
    const voice = createSnapshot('voice-1', 'voice.create', 'clone');
    voice.effectiveSelections[0].localLoadoutRevision = 'v1';
    voice.effectiveSelections[0].capabilityProfile = {
      inputRoles: [{ role: 'reference', mediaKind: 'audio', acceptedMimeTypes: ['audio/wav'] }],
    };
    const get = controller.services.aiConfig.get;
    controller.services.aiConfig.get = async query => query.slotId === 'voice' ? structuredClone(voice) : get(query);
    controller.services.ai.scenarioJobs.get = async () => ({ voiceReference: { voiceAssetId: 'recorded' } });
    const reference = await controller.importAsset('ref.wav', 'audio/wav', new Uint8Array(Buffer.from('STT_CHUNK_WAV')));
    const params = { ...structuredClone(defaultParams), script: '一段旁白。', voiceReference: reference,
      narration: 'auto', subtitle: false, stopAt: 'audio' };
    const preview = await controller.preview(params, params.script);
    assert.deepEqual(submittedJobs.map(job => job.options.selection.slotId), ['voice', 'narration']);
    assert.equal(submittedJobs[0].options.selection.expectedLocalLoadoutRevision, 'v1');
    const draft = { ...params, preview: preview.asset, previewKey: preview.key };
    const first = await controller.start(draft);
    const reused = await waitForTaskTerminal(controller, first.taskIds[0]);
    assert.equal(reused.state, 'complete', reused.error);
    assert.equal(submittedJobs.length, 2);
    voice.effectiveSelections[0].localLoadoutRevision = 'v2';
    const second = await controller.start(draft);
    const fresh = await waitForTaskTerminal(controller, second.taskIds[0]);
    assert.equal(fresh.state, 'complete', fresh.error);
    assert.equal(submittedJobs.length, 4);
    assert.equal(submittedJobs[2].options.selection.expectedLocalLoadoutRevision, 'v2');
  } finally { await controller.close(); }
});

test('an interrupted material batch retains completed items and cannot mix revisions', async () => {
  const { controller } = createHarness();
  try {
    const image = createSnapshot('pictures-1', 'image.generate', 'images');
    const reads = [];
    controller.services.aiConfig.get = async ({ slotId }) => {
      reads.push(slotId);
      assert.equal(slotId, 'image');
      return structuredClone(image);
    };
    const submissions = [];
    controller.services.ai.scenarioJobs.submit = async (spec, { selection }) => {
      submissions.push(selection);
      image.revision = 'pictures-2';
      return { job: { jobId: 'image-' + submissions.length, status: 'completed',
        artifacts: [{ artifactId: 'artifact-' + submissions.length, mimeType: 'image/png' }] } };
    };
    const { taskIds: [id] } = await controller.start({
      ...structuredClone(defaultParams), script: '花开。', terms: ['flower', 'garden'],
      materialSource: 'ai-image', narration: 'none', subtitle: false, stopAt: 'materials',
    });
    const paused = await waitForTaskTerminal(controller, id);
    assert.equal(paused.state, 'paused', paused.error);
    assert.equal(paused.materials.length, 1);
    assert.deepEqual(submissions, [{ slotId: 'image', expectedRevision: 'pictures-1' }]);
    image.revision = 'pictures-1';
    await controller.resume(id);
    const done = await waitForTaskTerminal(controller, id);
    assert.equal(done.state, 'complete', done.error);
    assert.equal(done.materials.length, 2);
    assert.equal(submissions.length, 2);
    assert.deepEqual(submissions[1], submissions[0]);
    assert.ok(reads.every(slotId => slotId === 'image'));
  } finally { await controller.close(); }
});

test('a stale preset cannot be submitted and explicitly clearing it uses the default voice', async () => {
  const { controller, submittedJobs } = createHarness();
  const params = { ...structuredClone(defaultParams), script: '雨过天晴。', stopAt: 'audio',
    voice: { type: 'preset', id: 'former' } };
  try {
    controller.services.aiConfig.listOptions = async () => ({ kind: 'preset-voices', options: [] });
    await assert.rejects(controller.preview(params, params.script), /原预设声音已不可用/);
    const { taskIds: [id] } = await controller.start(params);
    const stopped = await waitForTaskTerminal(controller, id);
    assert.match(stopped.error, /原预设声音已不可用/);
    assert.equal(stopped.jobs.length, 0);
    assert.equal(submittedJobs.length, 0);
    await controller.preview({ ...params, voice: null }, params.script);
    assert.equal(submittedJobs[0].spec.voiceRef, null);
    controller.services.aiConfig.listOptions = async () => { throw new Error('unrelated preset list'); };
    const voice = { type: 'voice-asset', id: 'recording' };
    await controller.preview({ ...params, voice }, params.script);
    assert.deepEqual(submittedJobs[1].spec.voiceRef, voice);
  } finally { await controller.close(); }
});

test('an unavailable preset list cannot block a saved preview or retrieval of submitted narration', async () => {
  let interrupt = false;
  const { controller, submittedJobs } = createHarness({
    async onMediaCall(action) {
      if (interrupt && action === 'probe') {
        interrupt = false;
        throw new Error('interrupted after submission');
      }
    },
  });
  const params = { ...structuredClone(defaultParams), script: '雨过天晴。', stopAt: 'audio',
    voice: { type: 'preset', id: 'v1' } };
  try {
    const preview = await controller.preview(params, params.script);
    interrupt = true;
    const { taskIds: [id] } = await controller.start(params);
    const stopped = await waitForTaskTerminal(controller, id);
    assert.match(stopped.error, /interrupted after submission/);
    assert.equal(stopped.jobs[0].id, submittedJobs[1].jobId);
    controller.services.aiConfig.listOptions = async () => { throw new Error('unavailable preset list'); };
    const reads = [];
    const get = controller.services.ai.scenarioJobs.get;
    controller.services.ai.scenarioJobs.get = async id => { reads.push(id); return get(id); };
    await controller.resume(id);
    assert.equal((await waitForTaskTerminal(controller, id)).state, 'complete');
    assert.deepEqual(reads, [submittedJobs[1].jobId]);
    const { taskIds: [reused] } = await controller.start({ ...params, preview: preview.asset, previewKey: preview.key });
    assert.equal((await waitForTaskTerminal(controller, reused)).state, 'complete');
    assert.equal(submittedJobs.length, 2);
  } finally { await controller.close(); }
});

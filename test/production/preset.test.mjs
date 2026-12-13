import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import appPackage from '../../package.json' with { type: 'json' };
import { defaultParams } from '../../src/production/types.ts';

await build({
  entryPoints: ['src/production/preset.ts'],
  outfile: '.nimi/local/test/preset.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
});
const { exportPreset, importPreset } = await import('../../.nimi/local/test/preset.mjs');

test('portable settings round-trip the script and layout without including workspace references', async () => {
  const draft = {
    ...defaultParams, script: '你好', topic: '旅行', terms: ['公园'], aspect: '16:9', batch: 3,
    materials: [{ name: 'private.jpg', relativePath: 'imports/private.jpg', mediaType: 'image/jpeg' }],
    voice: { type: 'voice-asset', id: 'private-voice' },
  };
  const json = exportPreset(draft, appPackage.version);
  assert.equal(JSON.parse(json).app_version, appPackage.version);
  assert.doesNotMatch(json, /private|relativePath|voice_name/);
  const copy = await importPreset(new File([json], 'moneyprinterturbo-settings.json'));
  assert.equal(copy.script, draft.script);
  assert.equal(copy.aspect, '16:9');
  assert.equal(copy.batch, 3);
  assert.equal(copy.transition, '');
  assert.deepEqual(copy.terms, ['公园']);
  assert.ok(!Object.hasOwn(copy, 'voice'));
  assert.ok(!Object.hasOwn(copy, 'materials'));
});

test('upstream settings import validates bounds and cannot apply unknown fields or account backups', async () => {
  const file = (params, schema = 'moneyprinterturbo.settings-preset') =>
    new File([JSON.stringify({ schema, version: 1, params })], 'settings.json');
  assert.deepEqual(await importPreset(file({
    video_terms: 'City, river', text_background_color: false, video_materials: ['private'], uploadPostKey: 'not-imported',
  })), { terms: ['City', 'river'], background: '' });
  await assert.rejects(importPreset(file({ video_count: 45 })), /batch/);
  await assert.rejects(importPreset(file({ video_aspect: ['9:16'] })), /aspect/);
  await assert.rejects(importPreset(file({}, 'account-backup')), /MoneyPrinterTurbo/);
});

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stageMediaBundle } from '../../scripts/prepare-media.mjs';

test('the copied Python interpreter stays inside the app after moving the bundle', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'mpt-media-staging-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const bin = path.join(source, 'python', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'python3.14'), 'fixture');
  if (process.platform !== 'win32') {
    await symlink('python3.14', path.join(bin, 'python3'));
  }
  await stageMediaBundle(source, path.join(root, 'Resources'));
  await rename(source, path.join(root, 'old-source'));
  await rename(path.join(root, 'Resources'), path.join(root, 'installed'));
  const copied = path.join(root, 'installed', 'moneyprinter-media', 'python', 'bin');
  assert.equal(await readFile(path.join(copied, 'python3.14'), 'utf8'), 'fixture');
  if (process.platform !== 'win32') {
    assert.equal(await readlink(path.join(copied, 'python3')), 'python3.14');
    assert.equal(await readFile(path.join(copied, 'python3'), 'utf8'), 'fixture');
  }
});

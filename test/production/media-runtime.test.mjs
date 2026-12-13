import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { mediaExecutables } from '../../src-electron/media-paths.ts';
await mkdir('.nimi/local/test',{recursive:true});
await build({entryPoints:['src-electron/media-runtime.ts'],outfile:'.nimi/local/test/media-runtime.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {MediaRuntime}=await import(pathToFileURL(path.resolve('.nimi/local/test/media-runtime.mjs')));

test('desktop media uses the staged interpreter and native tools for each target', () => {
  const root = path.resolve('resources', 'moneyprinter-media');
  assert.deepEqual(mediaExecutables(root, true, 'darwin'), {
    python: path.join(root, 'python', 'bin', 'python3.14'),
    ffmpeg: path.join(root, 'ffmpeg', 'bin', 'ffmpeg'),
    ffprobe: path.join(root, 'ffmpeg', 'bin', 'ffprobe'),
  });
  assert.deepEqual(mediaExecutables(root, true, 'win32'), {
    python: path.join(root, 'python', 'python.exe'),
    ffmpeg: path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe'),
    ffprobe: path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe'),
  });
  assert.equal(mediaExecutables(root, false, 'darwin').python, path.join(root, '.venv', 'bin', 'python'));
  assert.equal(mediaExecutables(root, false, 'win32').python, path.join(root, '.venv', 'Scripts', 'python.exe'));
});
test('a worker success envelope followed by an abnormal exit is rejected',async()=>{
  // Fault-only transport test. It supplies no media or product success evidence.
  const root=path.resolve('.nimi/local/test/worker-exit');await mkdir(path.join(root,'app'),{recursive:true});
  await writeFile(path.join(root,'app/__init__.py'),'');await writeFile(path.join(root,'app/media_worker.py'),'import sys\nprint(\'{"ok":true,"result":{"mustNotSucceed":true}}\')\nsys.exit(7)\n');
  const python=path.resolve('.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const media=new MediaRuntime({appRoot:root,scratchRoot:path.join(root,'scratch'),python,ffmpeg:'unused',ffprobe:'unused',resourceRoot:'unused'});
  media.availability=()=>({available:true,missing:[]});
  await assert.rejects(media.call('probe',{}),/异常退出 \(7\)/);
});

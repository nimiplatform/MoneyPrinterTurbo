import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { access, chmod, copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { mediaUv, setupMedia } from './setup-media.mjs';
import { mediaExecutables } from '../src-electron/media-paths.ts';
const root = path.resolve(import.meta.dirname, '..');
const cache = path.join(root, '.nimi/local/media-build');
const mac = process.platform === 'darwin' && process.arch === 'arm64';
async function run(command, args, cwd = root, env = process.env) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`Media build failed: ${command} (${code})`)),
    );
  });
}
async function sha(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
async function download(url, filename, expected) {
  await mkdir(path.dirname(filename), { recursive: true });
  try {
    await access(filename);
    if ((await sha(filename)) === expected) return filename;
  } catch {}
  const response = await fetch(url);
  if (!response.ok || !response.body)
    throw new Error(`Download failed (${response.status}): ${url}`);
  const pending = filename + '.download';
  await pipeline(Readable.fromWeb(response.body), createWriteStream(pending));
  if ((await sha(pending)) !== expected)
    throw new Error(`Checksum mismatch: ${filename}`);
  await copyFile(pending, filename);
  await rm(pending);
  return filename;
}
async function extract(archive, destination) {
  await mkdir(destination, { recursive: true });
  if (mac) {
    await run('/usr/bin/tar', ['-xf', archive, '-C', destination]);
    return;
  }
  await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:MPT_BUILD_ARCHIVE,$env:MPT_BUILD_DESTINATION)',
    ],
    root,
    { ...process.env, MPT_BUILD_ARCHIVE: archive, MPT_BUILD_DESTINATION: destination },
  );
}
async function prepareFFmpeg(ffmpeg) {
  if (mac) {
    const base = 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1787073674_9.0.1';
    const hashes = {
      ffmpeg: '8287a1b2229e05eb41859f073e18e6c52c60a778f2f5e6881070fe51b79407fe',
      ffprobe: '102a26b8940a053298d9929bfaae71e4b6ef65ba5f19a99a88c433108560741a',
    };
    for (const [tool, hash] of Object.entries(hashes)) {
      const archive = await download(
        `${base}/${tool}.zip`,
        path.join(cache, 'downloads', `${tool}-9.0.1-darwin-arm64.zip`),
        hash,
      );
      await extract(archive, path.join(ffmpeg, 'bin'));
      await chmod(path.join(ffmpeg, 'bin', tool), 0o755);
    }
    return;
  }
  try {
    await access(path.join(ffmpeg, 'bin/ffprobe.exe'));
  } catch {
    const archive = await download(
      'https://github.com/GyanD/codexffmpeg/releases/download/9.0.1/ffmpeg-9.0.1-essentials_build.zip',
      path.join(cache, 'downloads/ffmpeg-9.0.1.zip'),
      'fec81ae03971d9dd4be3ebe02e263bd2ec1d789483f931bdba5f5715e65da2e9',
    );
    await extract(archive, path.join(cache, 'extract'));
    await cp(path.join(cache, 'extract/ffmpeg-9.0.1-essentials_build'), ffmpeg, {
      recursive: true,
    });
  }
}

export async function prepareMedia() {
  if (!mac && !(process.platform === 'win32' && process.arch === 'x64'))
    throw new Error('Media packaging requires Windows x86_64 or macOS arm64.');
  await mkdir(cache, { recursive: true });
  const ffmpeg = path.join(cache, 'ffmpeg');
  await prepareFFmpeg(ffmpeg);
  setupMedia();
  await run(mediaUv, [
    'export',
    '--frozen',
    '--no-dev',
    '--format',
    'requirements-txt',
    '--output-file',
    path.join(cache, 'requirements-media.txt'),
  ]);
  const bundle = path.join(cache, 'moneyprinter-media');
  const pythonRoot = path.join(bundle, 'python');
  const { python } = mediaExecutables(bundle, true, process.platform);
  if (mac) {
    const filename = 'cpython-3.14.4+20260414-aarch64-apple-darwin-install_only_stripped.tar.gz';
    const archive = await download(
      `https://github.com/astral-sh/python-build-standalone/releases/download/20260414/${filename}`,
      path.join(cache, 'downloads', filename),
      '6f304f4ec30854611f23316578302235fb517cd970519ecdd11a8c4db87fd843',
    );
    // The standalone archive includes the top-level python/ directory.
    await extract(archive, bundle);
  } else if (!existsSync(python)) {
    const archive = await download(
      'https://www.python.org/ftp/python/3.14.4/python-3.14.4-embed-amd64.zip',
      path.join(cache, 'downloads/python-3.14.4.zip'),
      'cda80a9b1e75c0f1b4f9872ca1b417f0d19bce32facc811aea9180e70fad5fb9',
    );
    await extract(archive, pythonRoot);
  }
  const site = path.join(pythonRoot, mac ? 'lib/python3.14/site-packages' : 'Lib/site-packages');
  const pip = await download(
    'https://files.pythonhosted.org/packages/f3/6e/1736e5b4ae2b778ef2f81c47d797de9f891d4d8acb047a24ca37a60294dd/pip-26.2.1-py3-none-any.whl',
    path.join(cache, 'downloads/pip-26.2.1.zip'),
    '71138adf1f4ca900cdb7d289c21b7494329f2332b6d85f0e1c42108c0384ed3e',
  );
  await rm(site, { recursive: true, force: true });
  await extract(pip, site);
  if (!mac) {
    await writeFile(
      path.join(pythonRoot, 'python314._pth'),
      'python314.zip\n.\nLib/site-packages\n..\nimport site\n',
    );
  }
  await run(
    python,
    [
      '-B',
      '-m',
      'pip',
      'install',
      '--disable-pip-version-check',
      '--no-compile',
      '--no-warn-script-location',
      '--only-binary=:all:',
      '--require-hashes',
      '--no-deps',
      '--upgrade',
      '--target',
      site,
      '-r',
      path.join(cache, 'requirements-media.txt'),
    ],
    root,
    { ...process.env, PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' },
  );
  // Keep only the deterministic worker and its direct media dependencies in the package.
  for (const rel of [
    'app/media_worker.py',
    'app/__init__.py',
    'app/config/__init__.py',
    'app/config/config.py',
    'app/models/__init__.py',
    'app/models/schema.py',
    'app/models/const.py',
    'app/services/__init__.py',
    'app/services/video.py',
    'app/services/bgm.py',
    'app/services/utils/__init__.py',
    'app/services/utils/subtitle_shaping.py',
    'app/services/utils/video_effects.py',
    'app/utils/__init__.py',
    'app/utils/subtitle_reader.py',
    'app/utils/utils.py',
    'app/utils/file_security.py',
    'app/utils/logging_utils.py',
  ]) {
    await mkdir(path.dirname(path.join(bundle, rel)), { recursive: true });
    await copyFile(path.join(root, rel), path.join(bundle, rel));
  }
  await mkdir(path.join(bundle, 'resource/fonts'), { recursive: true });
  await copyFile(
    path.join(root, 'resource/fonts/NotoSansCJKsc-Regular.otf'),
    path.join(bundle, 'resource/fonts/NotoSansCJKsc-Regular.otf'),
  );
  await cp(ffmpeg, path.join(bundle, 'ffmpeg'), {
    recursive: true,
    filter: (src) => path.basename(src) !== 'ffplay.exe',
  });
  await cp(path.join(root, 'licenses'), path.join(bundle, 'licenses'), { recursive: true });
  await copyFile(path.join(root, 'LICENSE'), path.join(bundle, 'LICENSE'));
  await verifyMediaBundle(bundle);
  return bundle;
}

export async function stageMediaBundle(bundle, resources) {
  // Electron Packager's default extraResource copy rewrites relative Python
  // symlinks to absolute paths outside the signed application.
  await cp(bundle, path.join(resources, 'moneyprinter-media'), {
    recursive: true,
    verbatimSymlinks: true,
    force: false,
    errorOnExist: true,
  });
}

export async function verifyMediaBundle(bundle) {
  const tools = mediaExecutables(bundle, true, process.platform);
  await run(
    tools.python,
    [
      '-B',
      '-E',
      '-s',
      '-X',
      'utf8',
      '-c',
      [
        'from app.services import video',
        'from app.services.utils import subtitle_shaping',
        'from app.media_worker import handle',
        'import PIL, khatt',
        'track = handle("silence", {"duration": 0.25, "output": "check.wav"})',
        'assert track["audio"] and 0.24 <= track["duration"] <= 0.26, track',
      ].join('\n'),
    ],
    bundle,
    {
      ...process.env,
      MPT_SCRATCH_ROOT: path.join(cache, 'bundle-check'),
      MPT_RESOURCE_ROOT: path.join(bundle, 'resource'),
      IMAGEIO_FFMPEG_EXE: tools.ffmpeg,
      MPT_FFPROBE: tools.ffprobe,
    },
  );
  console.log('MoneyPrinterTurbo media tools verified:', bundle);
}
if (path.resolve(process.argv[1] || '') === path.join(root, 'scripts/prepare-media.mjs'))
  await prepareMedia();

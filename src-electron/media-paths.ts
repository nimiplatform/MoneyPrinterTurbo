import path from 'node:path';

// The release script verifies the same executable paths that the Host launches.
export function mediaExecutables(root: string, packaged: boolean, platform: NodeJS.Platform) {
  const windows = platform === 'win32';
  const tools = packaged ? root : path.join(root, '.nimi', 'local', 'media-build');
  const bin = path.join(tools, 'ffmpeg', 'bin');
  return {
    python: packaged
      ? path.join(root, 'python', windows ? 'python.exe' : 'bin/python3.14')
      : path.join(root, '.venv', windows ? 'Scripts/python.exe' : 'bin/python'),
    ffmpeg: path.join(bin, windows ? 'ffmpeg.exe' : 'ffmpeg'),
    ffprobe: path.join(bin, windows ? 'ffprobe.exe' : 'ffprobe'),
  };
}

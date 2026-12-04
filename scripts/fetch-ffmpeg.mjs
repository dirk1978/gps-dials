// Downloads the FFmpeg that ships inside the installers, for the platform this runs on.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BTBN = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
/** Gyan's full Windows build has the whisper filter, for finding speech, which BtbN's builds leave out. */
const GYAN = {
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-full_build.zip',
  sha256: 'f9a83be8f97b8989a223a15e4af234accd0842bacf7c126af5a3aae759785e48',
};
const FFMPEG_STATIC = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';
const OUT = join('vendor', 'ffmpeg');

const exe = process.platform === 'win32' ? '.exe' : '';

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Finds a file anywhere under a folder, by any of the names given, ignoring case. */
function findFile(dir, ...names) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(path, ...names);
      if (found) return found;
    } else if (names.includes(entry.name.toLowerCase())) {
      return path;
    }
  }
  return null;
}

/** Unpacks the tools and licence from an archive whose checksum has been checked. */
function unpack(name, archive) {
  const work = mkdtempSync(join(tmpdir(), 'ffmpeg-'));
  const file = join(work, name);
  writeFileSync(file, archive);
  execFileSync('tar', ['-xf', file, '-C', work]);
  for (const tool of ['ffmpeg', 'ffprobe']) copyFileSync(findFile(work, `${tool}${exe}`), join(OUT, `${tool}${exe}`));
  copyFileSync(findFile(work, 'license.txt', 'license'), join(OUT, 'FFMPEG-LICENSE.txt'));
  rmSync(work, { recursive: true, force: true });
}

/** BtbN's stable-branch GPL builds, which include NVIDIA, Intel and AMD encoders. */
async function fetchBtbn(platform, extension) {
  const name = `ffmpeg-n8.1-latest-${platform}-gpl-8.1.${extension}`;
  const [archive, sums] = await Promise.all([download(`${BTBN}/${name}`), download(`${BTBN}/checksums.sha256`)]);
  const expected = sums.toString().split('\n').find(line => line.endsWith(name))?.split(/\s+/)[0];
  const actual = createHash('sha256').update(archive).digest('hex');
  if (!expected || expected !== actual) throw new Error(`Checksum mismatch for ${name}`);
  unpack(name, archive);
}

/** Gyan's full Windows build: a fixed release, checked against the checksum GitHub records for it. */
async function fetchGyan() {
  const archive = await download(GYAN.url);
  if (createHash('sha256').update(archive).digest('hex') !== GYAN.sha256) throw new Error(`Checksum mismatch for ${GYAN.url}`);
  unpack(GYAN.url.split('/').pop(), archive);
  // A build without speech would ship without anyone noticing, so stop here instead.
  const help = execFileSync(join(OUT, 'ffmpeg.exe'), ['-hide_banner', '-h', 'filter=whisper']).toString();
  if (!/whisper AVOptions/i.test(help)) throw new Error('The Windows FFmpeg has no whisper filter, so finding speech would not work.');
}

async function fetchMac() {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    writeFileSync(join(OUT, tool), await download(`${FFMPEG_STATIC}/${tool}-darwin-${process.arch}`));
  }
  writeFileSync(join(OUT, 'FFMPEG-LICENSE.txt'), await download(`${FFMPEG_STATIC}/darwin-${process.arch}.LICENSE`));
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
if (process.platform === 'win32') await fetchGyan();
else if (process.platform === 'linux') await fetchBtbn('linux64', 'tar.xz');
else await fetchMac();

for (const tool of ['ffmpeg', 'ffprobe']) {
  const path = join(OUT, `${tool}${exe}`);
  if (!existsSync(path)) throw new Error(`${path} is missing`);
  chmodSync(path, 0o755);
  console.log(path, `${(statSync(path).size / 1e6).toFixed(0)} MB`);
}

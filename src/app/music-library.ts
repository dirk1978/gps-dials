/**
 * The main process's side of the music library: it asks Jamendo or Openverse, plays previews through the
 * app's own media scheme, and downloads the tracks you choose. Only tracks a search returned can
 * be previewed or downloaded, so the window can't be used to fetch anything else.
 *
 * Requests go through Electron's net.fetch, Chromium's own network code. Node's fetch trips an
 * internal check and throws in the main process when a server closes a preview the player has paused
 * reading while it buffers.
 */

import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { net } from 'electron';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseResults, searchUrl, trackFileName, type LibrarySearch, type LibraryTrack } from '../edit/music-library.ts';

const known = new Map<string, LibraryTrack>();
const previews = new Map<string, string>();
let userAgent = 'gps-dials';

export function setUserAgent(value: string): void {
  userAgent = value;
}

export async function searchLibrary(search: LibrarySearch): Promise<{ tracks: LibraryTrack[]; pages: number; count: number }> {
  // Openverse needs words. Jamendo without words lists its most popular music.
  if (search.source !== 'jamendo' && !search.query.trim()) return { tracks: [], pages: 0, count: 0 };
  const name = search.source === 'jamendo' ? 'Jamendo' : 'Openverse';
  let response: Response;
  try {
    response = await net.fetch(searchUrl(search), { headers: { 'User-Agent': userAgent, Accept: 'application/json' } });
  } catch {
    throw new Error(`Couldn't reach ${name}. Check the internet connection and try again.`);
  }
  if (response.status === 429) throw new Error(`${name} has had a lot of searches from this computer. Wait a minute and try again.`);
  if (!response.ok) throw new Error(`${name} didn't answer the search (${response.status}). Try again in a moment.`);
  const page = parseResults(search.source, await response.json());
  for (const track of page.tracks) known.set(track.id, track);
  return page;
}

/** A media-scheme address that plays a found track straight from where it lives. */
export function previewHost(id: string): string | null {
  const track = known.get(id);
  if (!track) return null;
  const host = `library-${previews.size + 1}`;
  previews.set(host, track.previewUrl || track.url);
  return host;
}

/** Streams a preview, passing on the player's requests for parts of the file so it can skip about. */
export async function servePreview(host: string, request: Request): Promise<Response | null> {
  const url = previews.get(host);
  if (!url) return null;
  const range = request.headers.get('range');
  const upstream = await net.fetch(url, { headers: { 'User-Agent': userAgent, ...(range ? { Range: range } : {}) } });
  const headers = new Headers({ 'Content-Type': upstream.headers.get('content-type') ?? 'audio/mpeg' });
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/** Downloads a found track into the folder given, unless it's there already, and returns where it is. */
export async function downloadTrack(id: string, folders: string[]): Promise<string> {
  const track = known.get(id);
  if (!track) throw new Error('That track isn\'t from a search any more. Search again and add it from there.');
  let lastError: unknown = null;
  for (const folder of folders) {
    const path = join(folder, trackFileName(track));
    if (existsSync(path)) return path;
    const part = `${path}.part`;
    try {
      mkdirSync(folder, { recursive: true });
      const response = await net.fetch(track.url, { headers: { 'User-Agent': userAgent } });
      if (!response.ok || !response.body) throw new Error(`The track couldn't be downloaded (${response.status}).`);
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(part));
      renameSync(part, path);
      return path;
    } catch (error) {
      rmSync(part, { force: true });
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The track couldn\'t be downloaded.');
}

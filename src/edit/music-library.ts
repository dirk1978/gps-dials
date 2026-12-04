/**
 * Free music to browse from inside the app: Jamendo's own catalogue, with its moods and tempos, and
 * Openverse, which searches Jamendo, ccMixter, Freesound and other Creative Commons libraries at once. Only licences that let you put the
 * music under a video, monetised or not, without changing your video's own licence are offered:
 * CC0, the public domain mark and CC BY, which asks for a credit.
 */

export const OPENVERSE_API = 'https://api.openverse.org/v1/audio/';
export const JAMENDO_API = 'https://api.jamendo.com/v3.0/tracks/';
/** GPS Dials' own Jamendo app ID. It only reads the public catalogue, so it's fine to publish. */
export const JAMENDO_CLIENT_ID = '09fdb2cc';
/** Licences that allow syncing music to a video for any use: no NC, no ND, and no SA, which would bind the whole video. */
export const SAFE_LICENSES = ['cc0', 'pdm', 'by'] as const;
export type SafeLicense = (typeof SAFE_LICENSES)[number];
export const PAGE_SIZE = 20;
/** Jamendo pages are bigger, as some of its tracks are left out for a licence that can't be confirmed. */
export const JAMENDO_PAGE_SIZE = 50;

export type LibraryKind = 'music' | 'sound_effect';
export type LibraryLength = '' | 'short' | 'medium' | 'long';
export type LibrarySource = 'jamendo' | 'openverse';
export type LibraryVocals = '' | 'instrumental' | 'vocal';
export type LibrarySpeed = '' | 'low' | 'medium' | 'high';

export interface LibrarySearch {
  source: LibrarySource;
  query: string;
  /** Openverse only: Jamendo is all music. */
  kind: LibraryKind;
  length: LibraryLength;
  /** Jamendo only. */
  vocals?: LibraryVocals;
  speed?: LibrarySpeed;
  page: number;
}

export interface LibraryTrack {
  id: string;
  title: string;
  creator: string;
  license: SafeLicense;
  licenseVersion: string;
  licenseUrl: string;
  /** Where the track lives, such as Jamendo. */
  provider: string;
  /** The page about the track, to credit and to check. */
  landingUrl: string;
  /** The audio file to download. */
  url: string;
  /** The audio to play as a preview, when it isn't the download. */
  previewUrl: string;
  /** Known not to be claimed by YouTube's Content ID. */
  contentIdFree: boolean;
  /** Which library it was found through. */
  via: 'Jamendo' | 'Openverse';
  /** Seconds, or 0 if not known. */
  duration: number;
  tags: string[];
  /** File extension to save it with. */
  extension: string;
}

/** What a piece of music needs said about it, kept with it on the timeline. */
export interface Credit {
  title: string;
  creator: string;
  /** Such as "CC BY 3.0". */
  licence: string;
  licenceUrl: string;
  source: string;
  /** Whether the licence asks for the credit, rather than it being a courtesy. */
  required: boolean;
  /** Which library it was found through. */
  via?: string;
}

const LENGTHS: Record<Exclude<LibraryLength, ''>, string> = { short: 'short', medium: 'medium', long: 'long' };
const EXTENSIONS: Record<string, string> = { mp32: 'mp3', mp3: 'mp3', mpeg: 'mp3', wav: 'wav', flac: 'flac', ogg: 'ogg', oga: 'ogg', opus: 'opus', m4a: 'm4a', aac: 'aac' };

/** Some libraries send names with HTML codes still in them, such as &amp;amp; for &. */
export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  // Twice, for names coded twice over.
  let out = text;
  for (let i = 0; i < 2; i++) {
    out = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] !== '#') return named[code.toLowerCase()] ?? whole;
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    });
  }
  return out;
}

export function searchUrl(search: LibrarySearch): string {
  return search.source === 'jamendo' ? jamendoUrl(search) : openverseUrl(search);
}

/** Jamendo, asked only for tracks with no NC, ND or SA term, that may be downloaded. */
export function jamendoUrl(search: LibrarySearch): string {
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: 'json',
    limit: String(JAMENDO_PAGE_SIZE),
    offset: String((Math.max(1, Math.floor(search.page)) - 1) * JAMENDO_PAGE_SIZE),
    include: 'musicinfo licenses',
    audioformat: 'mp32',
    audiodlformat: 'mp32',
    ccnc: 'false',
    ccnd: 'false',
    ccsa: 'false',
    fullcount: 'true',
  });
  const query = search.query.trim();
  if (query) params.set('search', query);
  else params.set('order', 'popularity_total');
  if (search.length) params.set('durationbetween', JAMENDO_LENGTHS[search.length]);
  if (search.vocals) params.set('vocalinstrumental', search.vocals);
  if (search.speed) params.set('speed', JAMENDO_SPEEDS[search.speed]);
  return `${JAMENDO_API}?${params}`;
}

const JAMENDO_LENGTHS: Record<Exclude<LibraryLength, ''>, string> = { short: '30_120', medium: '120_600', long: '600_7200' };
const JAMENDO_SPEEDS: Record<Exclude<LibrarySpeed, ''>, string> = { low: 'verylow low', medium: 'medium', high: 'high veryhigh' };

/** Reads a page of Jamendo results. A track whose licence can't be read, or that may not be downloaded, is left out. */
export function parseJamendo(body: unknown): { tracks: LibraryTrack[]; pages: number; count: number } {
  const page = (body && typeof body === 'object' ? body : {}) as { headers?: { results_fullcount?: number; status?: string; error_message?: string }; results?: unknown[] };
  if (page.headers?.status && page.headers.status !== 'success') throw new Error(page.headers.error_message || 'Jamendo didn\'t answer the search.');
  const tracks: LibraryTrack[] = [];
  for (const raw of Array.isArray(page.results) ? page.results : []) {
    const r = raw as Record<string, unknown>;
    const licences = (r.licenses ?? {}) as Record<string, unknown>;
    if (['ccnc', 'ccnd', 'ccsa'].some(k => String(licences[k]) === 'true') || r.audiodownload_allowed === false) continue;
    const licenceUrl = String(r.license_ccurl ?? '').replace(/^http:/, 'https:');
    const by = /creativecommons\.org\/licenses\/by\/(\d(?:\.\d)?)?/.exec(licenceUrl);
    const zero = /creativecommons\.org\/publicdomain\/zero\//.test(licenceUrl);
    const url = String(r.audiodownload || r.audio || '');
    if ((!by && !zero) || !url.startsWith('https://')) continue;
    const info = (r.musicinfo ?? {}) as { tags?: Record<string, unknown> };
    const tags = ['genres', 'vartags', 'instruments'].flatMap(k => (Array.isArray(info.tags?.[k]) ? info.tags![k] as unknown[] : []));
    tracks.push({
      id: `jamendo-${String(r.id ?? url)}`,
      title: decodeEntities(String(r.name ?? '')).trim() || 'Untitled',
      creator: decodeEntities(String(r.artist_name ?? '')).trim() || 'Unknown artist',
      license: zero ? 'cc0' : 'by',
      licenseVersion: by?.[1] ?? '',
      licenseUrl: licenceUrl,
      provider: 'jamendo',
      landingUrl: String(r.shareurl ?? ''),
      url,
      previewUrl: String(r.audio || url),
      duration: Number(r.duration) > 0 ? Number(r.duration) : 0,
      tags: [...new Set(tags.filter((t): t is string => typeof t === 'string' && t.length > 0))].slice(0, 6),
      extension: 'mp3',
      contentIdFree: r.content_id_free === true,
      via: 'Jamendo',
    });
  }
  const count = Math.max(0, Number(page.headers?.results_fullcount) || tracks.length);
  return { tracks, pages: Math.ceil(count / JAMENDO_PAGE_SIZE), count };
}

export function parseResults(source: LibrarySource, body: unknown): { tracks: LibraryTrack[]; pages: number; count: number } {
  return source === 'jamendo' ? parseJamendo(body) : parseOpenverse(body);
}

export function openverseUrl(search: LibrarySearch): string {
  const params = new URLSearchParams({
    q: search.query.trim(),
    license: SAFE_LICENSES.join(','),
    category: search.kind,
    page_size: String(PAGE_SIZE),
    page: String(Math.max(1, Math.floor(search.page))),
    mature: 'false',
  });
  if (search.length) params.set('length', LENGTHS[search.length]);
  return `${OPENVERSE_API}?${params}`;
}

/** Reads a page of Openverse results, keeping only tracks with a safe licence and a file that can be downloaded. */
export function parseOpenverse(body: unknown): { tracks: LibraryTrack[]; pages: number; count: number } {
  const page = (body && typeof body === 'object' ? body : {}) as { results?: unknown[]; page_count?: number; result_count?: number };
  const tracks: LibraryTrack[] = [];
  for (const raw of Array.isArray(page.results) ? page.results : []) {
    const r = raw as Record<string, unknown>;
    const license = String(r.license ?? '').toLowerCase();
    const url = String(r.url ?? '');
    if (!(SAFE_LICENSES as readonly string[]).includes(license) || !url.startsWith('https://')) continue;
    const type = String(r.filetype ?? url.split('?')[0].split('.').pop() ?? '').toLowerCase();
    tracks.push({
      id: String(r.id ?? url),
      title: decodeEntities(String(r.title ?? '')).trim() || 'Untitled',
      creator: decodeEntities(String(r.creator ?? '')).trim() || 'Unknown artist',
      license: license as SafeLicense,
      licenseVersion: String(r.license_version ?? ''),
      licenseUrl: String(r.license_url ?? ''),
      provider: String(r.source ?? r.provider ?? ''),
      landingUrl: String(r.foreign_landing_url ?? ''),
      url,
      duration: Number(r.duration) > 0 ? Number(r.duration) / 1000 : 0,
      tags: [...new Set([...(Array.isArray(r.genres) ? r.genres : []), ...(Array.isArray(r.tags) ? r.tags : []).map(t => (t as { name?: string })?.name)]
        .filter((t): t is string => typeof t === 'string' && t.length > 0 && !/^speed_/.test(t)))].slice(0, 6),
      extension: EXTENSIONS[type] ?? 'mp3',
      previewUrl: url,
      contentIdFree: false,
      via: 'Openverse',
    });
  }
  return { tracks, pages: Math.max(0, Number(page.page_count) || 0), count: Math.max(0, Number(page.result_count) || 0) };
}

export function licenceLabel(license: string, version = ''): string {
  if (license === 'cc0') return 'CC0';
  if (license === 'pdm') return 'Public domain';
  return `CC ${license.toUpperCase()}${version ? ` ${version}` : ''}`;
}

export function creditFor(track: LibraryTrack): Credit {
  return {
    title: track.title, creator: track.creator, licence: licenceLabel(track.license, track.licenseVersion), licenceUrl: track.licenseUrl,
    source: track.landingUrl, required: track.license === 'by', via: track.via,
  };
}

/** One line for a description: what, who, where, and the licence. */
export function creditLine(c: Credit): string {
  const where = c.source ? ` (${c.source})` : '';
  const licence = c.licenceUrl ? `${c.licence}, ${c.licenceUrl}` : c.licence;
  return `"${c.title}" by ${c.creator}${where}, licensed under ${licence}`;
}

/** The credits for a video, ready to paste into a description, or null if nothing in it has a credit. */
export function creditsText(credits: Credit[]): string | null {
  const seen = new Set<string>();
  const lines = credits.map(creditLine).filter(line => !seen.has(line) && seen.add(line));
  if (!lines.length) return null;
  const vias = [...new Set(credits.map(c => c.via).filter((v): v is string => Boolean(v)))];
  const where: Record<string, string> = { Jamendo: 'Jamendo (https://www.jamendo.com)', Openverse: 'Openverse (https://openverse.org)' };
  const found = vias.length ? `\nFound through ${vias.map(v => where[v] ?? v).join(' and ')}.\n` : '';
  return `Music\n${lines.map(l => `- ${l}`).join('\n')}\n${found}`;
}

/** A tidy, safe file name for a downloaded track. */
export function trackFileName(track: LibraryTrack): string {
  const clean = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${clean(track.creator)} - ${clean(track.title)}.${track.extension}`.replace(/^[ .]+/, '');
}

export function normaliseCredit(raw: unknown): Credit | undefined {
  const c = raw as Partial<Credit> | null | undefined;
  if (!c || typeof c !== 'object' || typeof c.title !== 'string' || typeof c.creator !== 'string') return undefined;
  return {
    title: c.title, creator: c.creator, licence: String(c.licence ?? ''), licenceUrl: String(c.licenceUrl ?? ''), source: String(c.source ?? ''), required: c.required === true,
    ...(typeof c.via === 'string' ? { via: c.via } : {}),
  };
}

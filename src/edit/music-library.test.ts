import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, parseResults, creditFor, creditsText, licenceLabel, parseOpenverse, searchUrl, trackFileName } from './music-library.ts';
import { EMPTY_TIMELINE, addMusic, addPieces, musicCredits, normaliseTimeline } from './timeline.ts';

const result = (over: Record<string, unknown> = {}) => ({
  id: 'a1', title: 'Upbeat Corporate', creator: 'Soundrider/Dope', license: 'by', license_version: '3.0',
  license_url: 'https://creativecommons.org/licenses/by/3.0/', source: 'jamendo', foreign_landing_url: 'https://www.jamendo.com/track/1670486',
  url: 'https://prod-1.storage.jamendo.com/?trackid=1670486&format=mp32', filetype: 'mp32', duration: 100000,
  genres: ['corporate'], tags: [{ name: 'happy' }, { name: 'speed_high' }], ...over,
});

test('searches only ask for licences that are safe under a video', () => {
  const url = new URL(searchUrl({ source: 'openverse', query: ' upbeat ', kind: 'music', length: 'short', page: 2 }));
  assert.equal(url.searchParams.get('q'), 'upbeat');
  assert.equal(url.searchParams.get('license'), 'cc0,pdm,by');
  assert.equal(url.searchParams.get('category'), 'music');
  assert.equal(url.searchParams.get('length'), 'short');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(new URL(searchUrl({ source: 'openverse', query: 'x', kind: 'sound_effect', length: '', page: 1 })).searchParams.has('length'), false);
});

test('results are read, and anything unsafe or not downloadable is dropped', () => {
  const page = parseOpenverse({
    page_count: 3, result_count: 55,
    results: [result(), result({ id: 'nc', license: 'by-nc' }), result({ id: 'sa', license: 'by-sa' }), result({ id: 'plain', url: 'http://x/a.mp3' }), result({ id: 'z', license: 'cc0', filetype: 'wav', duration: null })],
  });
  assert.deepEqual(page.tracks.map(t => t.id), ['a1', 'z']);
  assert.deepEqual([page.pages, page.count], [3, 55]);
  const [t, z] = page.tracks;
  assert.deepEqual([t.duration, t.extension, t.tags], [100, 'mp3', ['corporate', 'happy']]);
  assert.deepEqual([z.duration, z.extension], [0, 'wav']);
  assert.deepEqual(parseOpenverse(null).tracks, []);
});

test('credits say who, what, where and the licence, and whether they are owed', () => {
  const [track] = parseOpenverse({ results: [result()] }).tracks;
  const credit = creditFor(track);
  assert.equal(credit.required, true);
  assert.equal(licenceLabel('cc0'), 'CC0');
  assert.equal(licenceLabel('by', '4.0'), 'CC BY 4.0');
  const text = creditsText([credit, credit])!;
  assert.match(text, /"Upbeat Corporate" by Soundrider\/Dope \(https:\/\/www\.jamendo\.com\/track\/1670486\), licensed under CC BY 3\.0, https:\/\/creativecommons/);
  assert.equal(text.split('\n').filter(l => l.startsWith('- ')).length, 1, 'the same song twice is credited once');
  assert.equal(creditsText([]), null);
  assert.equal(trackFileName({ ...track, title: 'A/B: "C"?' }), 'Soundrider Dope - A B C.mp3');
});

test('music keeps its credit on the timeline and in a saved project', () => {
  const [track] = parseOpenverse({ results: [result()] }).tracks;
  let t = addPieces(EMPTY_TIMELINE, [{ path: 'a.mp4', from: 0, to: 30 }]);
  t = addMusic(t, { path: 'song.mp3', name: 'Song', duration: 100, credit: creditFor(track) }, 0);
  t = addMusic(t, { path: 'mine.mp3', name: 'Mine', duration: 100 }, 5);
  t = addMusic(t, { path: 'late.mp3', name: 'Late', duration: 100, credit: { ...creditFor(track), title: 'Late' } }, 60);
  assert.deepEqual(musicCredits(t).map(c => c.title), ['Upbeat Corporate'], 'music after the end and your own music need no credit');
  const saved = normaliseTimeline(JSON.parse(JSON.stringify(t)));
  assert.deepEqual(saved.music[0].credit, t.music[0].credit);
  assert.equal(saved.music[1].credit, undefined);
});

test('names with HTML codes in them read properly', () => {
  assert.equal(decodeEntities('Key, Kida &amp;amp; Eddie &#39;Live&#x27; &lt;3 &bogus;'), "Key, Kida & Eddie 'Live' <3 &bogus;");
  assert.equal(parseOpenverse({ results: [result({ creator: 'A &amp; B' })] }).tracks[0].creator, 'A & B');
});

const jamendo = (over: Record<string, unknown> = {}) => ({
  id: '1502333', name: 'Moonlight', duration: 131, artist_name: 'Jamvortix', license_ccurl: 'http://creativecommons.org/licenses/by/3.0/',
  audio: 'https://prod-1.storage.jamendo.com/?trackid=1502333&format=mp32', audiodownload: 'https://prod-1.storage.jamendo.com/download/track/1502333/mp32/',
  shareurl: 'https://www.jamendo.com/track/1502333', audiodownload_allowed: true, content_id_free: true,
  musicinfo: { tags: { genres: ['chillout'], instruments: ['acousticguitar'], vartags: ['happy'] } },
  licenses: { ccnc: 'false', ccnd: 'false', ccsa: 'false' }, ...over,
});

test('Jamendo is asked only for music that is safe under a video', () => {
  const url = new URL(searchUrl({ source: 'jamendo', query: 'chill', kind: 'music', length: 'short', vocals: 'instrumental', speed: 'high', page: 3 }));
  assert.equal(url.origin + url.pathname, 'https://api.jamendo.com/v3.0/tracks/');
  for (const k of ['ccnc', 'ccnd', 'ccsa']) assert.equal(url.searchParams.get(k), 'false');
  assert.deepEqual(['search', 'offset', 'durationbetween', 'vocalinstrumental', 'speed'].map(k => url.searchParams.get(k)), ['chill', '100', '30_120', 'instrumental', 'high veryhigh']);
  assert.equal(new URL(searchUrl({ source: 'jamendo', query: '', kind: 'music', length: '', page: 1 })).searchParams.get('order'), 'popularity_total', 'no words: the most popular');
});

test('Jamendo results are read, and any with an unreadable or unsafe licence are left out', () => {
  const page = parseResults('jamendo', {
    headers: { status: 'success', results_fullcount: 45 },
    results: [jamendo(), jamendo({ id: '2', license_ccurl: '' }), jamendo({ id: '3', licenses: { ccsa: 'true' } }), jamendo({ id: '4', audiodownload_allowed: false }),
      jamendo({ id: '5', license_ccurl: 'http://creativecommons.org/licenses/by-sa/3.0/' }), jamendo({ id: '6', license_ccurl: 'http://creativecommons.org/licenses/by/2.0/fr/', content_id_free: false })],
  });
  assert.deepEqual(page.tracks.map(t => t.id), ['jamendo-1502333', 'jamendo-6']);
  assert.deepEqual([page.count, page.pages], [45, 1]);
  const [t, fr] = page.tracks;
  assert.equal(t.url, 'https://prod-1.storage.jamendo.com/download/track/1502333/mp32/', 'downloads the file meant for downloading');
  assert.match(t.previewUrl, /\?trackid=1502333/);
  assert.deepEqual([t.license, t.licenseVersion, t.licenseUrl, t.contentIdFree, t.tags], ['by', '3.0', 'https://creativecommons.org/licenses/by/3.0/', true, ['chillout', 'happy', 'acousticguitar']]);
  assert.deepEqual([fr.licenseVersion, fr.contentIdFree], ['2.0', false]);
  assert.match(creditsText([creditFor(t)])!, /Found through Jamendo \(https:\/\/www\.jamendo\.com\)/);
  assert.throws(() => parseResults('jamendo', { headers: { status: 'failed', error_message: 'Your credential is not authorized.' } }), /not authorized/);
});

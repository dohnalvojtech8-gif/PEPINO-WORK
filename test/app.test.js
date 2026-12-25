import test from 'node:test';
import assert from 'node:assert/strict';
import { splitWord, syllabify } from '../public/syllables.js';
import { beatCounts, targetSyllables, rateLine } from '../public/flow.js';
import { detectTempo, tapTempo } from '../public/tempo.js';
import { existsSync, readdirSync } from 'node:fs';
import { KITS, beatSteps } from '../public/drums.js';
import { GALLERY, isBuiltIn } from '../public/sounds.js';
import { parseLink } from '../public/sources.js';

test('česká slova', () => {
  const words = `člo-věk dě-lá můj text vlk prst ví-tr mo-hl ja-bl-ko čtvr-tek zmr-zl se-dm o-sm o-sm-de-sát
    srd-ce ml-ha au-to dou-fat mou-cha ku-chy-ně mat-ka pou-ze pou-ta na-u-čit po-u-žít ne-u-mím ne-u-dě-lal
    rá-di-o vzpo-mín-ka pr-ší kniž-ka do-bře mi-lo-vat slun-ce dok-tor kos-mos`.split(/\s+/);
  for (const w of words)
    assert.equal(splitWord(w.replaceAll('-', '')).join('-'), w);
  assert.equal(splitWord('lžíce').length, 2);
  assert.equal(splitWord('neutrální').length, 3);
});

test('řádek, předložky a opravy', () => {
  const s = (l, d) => syllabify(l, d).map((x) => x.text);
  assert.deepEqual(s('Jdu v noci k tobě, beat!'), ['Jdu', 'v no', 'ci', 'k to', 'bě', 'beat']);
  assert.deepEqual(s('Homie', { homie: 'ho-mie' }), ['Ho', 'mie']);
  assert.equal(s('c\u030clove\u030ck').length, 2);
  assert.equal(s('constructor').length, 3);
  assert.deepEqual(s(''), []);
  assert.deepEqual(s('v'), []);
});

test('rozložení taktu', () => {
  assert.deepEqual(beatCounts(12), [3, 3, 3, 3]);
  assert.deepEqual(beatCounts(10), [3, 2, 3, 2]);
  assert.deepEqual(beatCounts(1), [1, 0, 0, 0]);
  assert.equal(targetSyllables(90, 'rap', 'mid'), 12);
  assert.ok(targetSyllables(140, 'rap', 'mid') < 12);
  assert.equal(rateLine(11, 12), 'fit');
  assert.equal(rateLine(14, 12), 'long');
});

function drums(bpm, seconds, start) {
  const sr = 22050;
  const x = new Float32Array(sr * seconds);
  const add = (t, len, f) => {
    const o = Math.round(t * sr);
    for (let i = 0; i < len * sr && o + i < x.length; i++) x[o + i] += f(i / sr) * Math.exp((-5 * i) / (len * sr));
  };
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0, t = start; t < seconds; i++, t = start + (i * 15) / bpm) {
    const s = i % 16;
    if ([0, 7, 10].includes(s)) add(t, 0.25, (u) => 0.9 * Math.sin(2 * Math.PI * 55 * u));
    if ([4, 12].includes(s)) add(t, 0.15, () => 0.5 * rnd());
    if (s % 2 === 0) add(t, 0.04, () => 0.15 * rnd());
  }
  return [x, sr];
}

test('tempo ze zvuku', () => {
  for (const bpm of [72, 84, 90, 93.5, 100, 120, 140]) {
    const r = detectTempo(...drums(bpm, 40, 0.5));
    assert.ok(Math.abs(r.bpm - bpm) < 0.2, `${bpm} → ${r.bpm}`);
    const bar = 240 / bpm;
    const err = (((r.offset - 0.5) % bar) + bar) % bar;
    assert.ok(Math.min(err, bar - err) < 0.04, `první doba při ${bpm}: ${r.offset}`);
  }
  assert.equal(detectTempo(new Float32Array(22050 * 10), 22050), null);
});

test('ťukání a odkazy', () => {
  assert.equal(tapTempo([0, 0.66, 1.34, 2]), 90);
  assert.equal(tapTempo([0, 1]), null);
  const yt = { type: 'youtube', id: 'dQw4w9WgXcQ' };
  for (const l of ['https://youtu.be/dQw4w9WgXcQ?si=x', 'https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ&t=3',
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ'])
    assert.deepEqual(parseLink(l), yt);
  assert.equal(parseLink('https://open.spotify.com/intl-cs/track/11dFghVXANMlKmJXsNCbNl?si=1').id, 'spotify:track:11dFghVXANMlKmJXsNCbNl');
  assert.equal(parseLink('https://example.com'), null);
});

test('galerie a sady', () => {
  const dir = new URL('../public/sounds/', import.meta.url);
  const ids = Object.values(GALLERY).flat().map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(existsSync(new URL(`${id}.wav`, dir)), id);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith('.wav')).length, ids.length);
  for (const kit of Object.values(KITS)) {
    for (const t of kit.tracks) {
      assert.ok(isBuiltIn(t.sound), t.sound);
      assert.equal(t.steps.length, beatSteps(kit), `${kit.name}: ${t.sound}`);
    }
  }
});

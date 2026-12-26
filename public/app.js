import { syllabify } from './syllables.js';
import { GENRES, DENSITY, barSeconds, beatCounts, clampBpm, rateLine, targetSyllables } from './flow.js';
import { detectTempo, tapTempo } from './tempo.js';
import { parseLink, spotifySource, youtubeSource } from './sources.js';
import { KITS, beatSteps, copyBeat, renderDrums } from './drums.js';
import { GALLERY, createSoundLoader, soundName } from './sounds.js';
import { audioContext, createEngine, passLength, playSample, renderSong, stopSamples, takeSpan } from './engine.js';
import { arrange, guessRole, roleOf, suggestSteps, suggestedVolume } from './rhythm.js';
import { LOOP_SECONDS, planFit, soundStart, stretch } from './stretch.js';
import { encodeMp3 } from './mp3.js';
import { encodeWav } from './wav.js';
import { $, clockText, decimal, el, fileName, offerBlob, onScrub, seekBar, uid } from './ui.js';
import { createPages } from './pages.js';
import { createLive, keepAwake } from './live.js';
import { deleteBlob, loadBlob, loadState, saveBlob, saveState } from './store.js';

const syllableWord = (n) => (n === 1 ? 'slabika' : n > 1 && n < 5 ? 'slabiky' : 'slabik');

// --- Data ---------------------------------------------------------------

const emptyBars = (n) => Array(n).fill('');
const newPart = (type, genre, lines = []) => ({
  type,
  bars: [...lines, ...emptyBars(Math.max(0, GENRES[genre][type] - lines.length))],
});

function newSong(title, lines) {
  return {
    id: uid(),
    title,
    genre: 'rap',
    density: 'mid',
    bpm: GENRES.rap.bpm,
    bpmSet: false, // true, jakmile tempo pochází z beatu nebo od uživatele
    offset: 0, // čas prvního taktu textu
    beat: { type: 'drums' },
    pattern: null, // vlastní beat; null = sada podle žánru
    kit: null, // naposledy zvolená sada, určuje i navržený rytmus
    parts: [newPart('verse', 'rap', lines), newPart('chorus', 'rap')],
    takes: [],
    mix: { beat: 0.8, voice: 1, room: 0.15, from: 0, to: null, fade: false },
  };
}

const state = loadState() ?? {
  custom: {},
  songs: [
    newSong('Ukázka', [
      'Sedím doma v noci, do sešitu píšu',
      'venku prší na střechy a já to slyším',
      'beat mi klepe v hlavě, nechci ještě spát',
      'slova padaj na doby jak kapky na plech',
    ]),
  ],
};
state.sounds ??= []; // vlastní zvuky [{ id, name, role }]
state.beats ??= []; // uložené beaty [{ id, name, bpm, tracks }]
state.tracks ??= []; // hotové skladby [{ id, name, format, seconds, created }]
state.files ??= []; // nahrané beaty [{ id, name, bpm, offset }], id je zároveň klíč uloženého zvuku
for (const { id, beat, offset } of state.songs) {
  // Dřív patřil soubor s beatem jen jednomu textu.
  if (beat.type !== 'file' || beat.file) continue;
  beat.file = `beat-${id}`;
  state.files.push({ id: beat.file, name: beat.name, bpm: beat.detected, offset });
}
state.current ??= state.songs[0].id;
let song = state.songs.find((s) => s.id === state.current) ?? state.songs[0];

let saveTimer;
let saveFailed = false;
function saveNow() {
  clearTimeout(saveTimer);
  state.current = song.id;
  const ok = saveState(state);
  if (!ok && !saveFailed) toast('Prohlížeč nedovolil text uložit. Zkopíruj si ho, ať o něj nepřijdeš.');
  saveFailed = !ok;
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}
addEventListener('pagehide', saveNow);

// --- Hlášky -------------------------------------------------------------

let toastTimer;
let toastDone = null;
function toast(text, undo, done) {
  toastDone?.();
  toastDone = done ?? null;
  clearTimeout(toastTimer);
  const [label, button] = $('toast').children;
  label.textContent = text;
  button.textContent = undo ? 'Vrátit' : '';
  button.onclick = () => {
    toastDone = null;
    $('toast').hidden = true;
    undo();
  };
  $('toast').hidden = false;
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
    toastDone?.();
    toastDone = null;
  }, undo ? 7000 : 4500);
}

function notice(text) {
  $('notice').textContent = text ?? '';
  $('notice').hidden = !text;
}

// --- Beat ---------------------------------------------------------------

const buffers = new Map(); // dekódované záběry podle id
let beatBuffer = null;
let external = null; // YouTube nebo Spotify
let loadToken = 0;

const toBuffer = (channels, sampleRate) => {
  const buffer = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate });
  channels.forEach((c, i) => buffer.copyToChannel(c, i));
  return buffer;
};
const channelsOf = (buffer) => Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
function toMono(buffer) {
  const [left, right] = channelsOf(buffer);
  return right ? left.map((v, i) => (v + right[i]) / 2) : left;
}

/** Vlastní krátký zvuk ořízne o ticho na začátku, aby zazněl přesně na dobu. */
function prepareOwn(buffer) {
  if (buffer.duration >= LOOP_SECONDS) return buffer;
  const from = soundStart(toMono(buffer), buffer.sampleRate);
  return from ? toBuffer(channelsOf(buffer).map((c) => c.slice(from)), buffer.sampleRate) : buffer;
}

const sounds = createSoundLoader(
  (data) => audioContext().decodeAudioData(data),
  async (id) => {
    const blob = await loadBlob(`sound-${id}`);
    if (!blob) throw new Error('Vlastní zvuk už v prohlížeči není.');
    const buffer = prepareOwn(await audioContext().decodeAudioData(await blob.arrayBuffer()));
    const own = state.sounds.find((s) => s.id === id);
    if (own) own.role ??= guessRole(toMono(buffer), buffer.sampleRate, LOOP_SECONDS);
    return buffer;
  },
);

/** Smyčka natažená na celé takty v daném tempu. */
const fitted = new Map();
function fittedSound(id, bpm, pitch = 0) {
  const key = `${id}|${bpm}|${pitch}`;
  if (!fitted.has(key)) {
    if (fitted.size > 12) fitted.delete(fitted.keys().next().value);
    const work = sounds.get(id).then((buffer) => {
      const { from, bars, seconds } = planFit(toMono(buffer), buffer.sampleRate, bpm);
      const cut = (s) => Math.round(s * buffer.sampleRate);
      const part = channelsOf(buffer).map((c) => c.slice(cut(from), cut(from + seconds)));
      // Změna výšky zvuk ještě zrychlí nebo zpomalí, délka s tím musí počítat.
      return toBuffer(stretch(part, cut(bars * barSeconds(bpm) * 2 ** (pitch / 12))), buffer.sampleRate);
    });
    work.catch(() => fitted.delete(key));
    fitted.set(key, work);
  }
  return fitted.get(key);
}

const renderBeat = (beat, bpm) =>
  renderDrums(beat, bpm, 44100, (track) => (track.fit ? fittedSound(track.sound, bpm, track.pitch) : sounds.get(track.sound)));

const kitKey = () => song.kit ?? GENRES[song.genre].beat;
const currentBeat = () => song.pattern ?? KITS[GENRES[song.genre].beat];

const mixable = () => song.beat.type === 'drums' || song.beat.type === 'file';
const lyricBars = () => song.parts.reduce((n, p) => n + p.bars.length, 0);

function liveTakes() {
  return song.takes.filter((t) => buffers.has(t.id));
}

function songLength() {
  const takesEnd = Math.max(0, ...liveTakes().map((t) => takeSpan({ ...t, buffer: buffers.get(t.id) }).to));
  const beatEnd =
    song.beat.type === 'file' ? (beatBuffer?.duration ?? 0) : song.offset + lyricBars() * barSeconds(song.bpm);
  return Math.max(beatEnd, takesEnd);
}

const songEnd = () => Math.min(song.mix.to ?? Infinity, songLength());

const viewCache = new WeakMap(); // stálé objekty záběrů, aby je zvuk poznal při změně hlasitosti
function project() {
  return {
    beat: beatBuffer,
    loop: song.beat.type === 'drums',
    bpm: song.bpm,
    end: songEnd(),
    repeat: !song.takes.length,
    mix: song.mix,
    takes: liveTakes().map((take) => {
      if (!viewCache.has(take)) viewCache.set(take, {});
      return Object.assign(viewCache.get(take), take, { buffer: buffers.get(take.id), dry: !isVoice(take) });
    }),
  };
}

const engine = createEngine(project, drawTransport);
const player = () => (mixable() ? engine : external);

async function refreshDrums() {
  const token = ++loadToken;
  const loop = await renderBeat(currentBeat(), song.bpm);
  if (token !== loadToken) return false;
  beatBuffer = loop;
  return true;
}

function dropPlayers() {
  if (engine.recording()) engine.finishRecording();
  engine.stop();
  external?.destroy();
  external = null;
  beatBuffer = null;
  $('player').hidden = true;
  $('player').replaceChildren();
}

/** Připraví přehrávání podle song.beat. */
async function openBeat() {
  dropPlayers();
  engine.seek(0);
  notice();
  const token = ++loadToken;
  const { type, id } = song.beat;
  drawSource('Načítám…');
  try {
    if (type === 'drums') {
      if (!(await refreshDrums())) return;
    } else if (type === 'file') {
      const blob = await loadBlob(song.beat.file);
      if (!blob) throw new Error('Nahraný beat už v prohlížeči není. Nahraj soubor znovu.');
      const buffer = await audioContext().decodeAudioData(await blob.arrayBuffer());
      if (token !== loadToken) return;
      beatBuffer = buffer;
    } else {
      $('player').hidden = false;
      $('player').className = type;
      const open = type === 'youtube' ? youtubeSource : spotifySource;
      const slot = el('div');
      slot.style.height = '100%';
      $('player').replaceChildren(slot);
      const source = await open(slot, id, { onChange: drawTransport, onError: notice });
      if (token !== loadToken) return source.destroy();
      external = source;
    }
  } catch (error) {
    if (token !== loadToken) return;
    notice(error.message || 'Beat se nepodařilo načíst.');
    $('player').hidden = !$('player').querySelector('iframe');
  }
  drawSource();
  drawTransport();
  drawMix();
  drawSounds();
}

const isVoice = (take) => !take.sound && !take.beat;
const takeName = (take, owner = song) =>
  take.name ??
  take.beat?.name ??
  (take.sound ? soundName(take.sound, state.sounds) : `Hlas ${owner.takes.filter(isVoice).indexOf(take) + 1}`);

async function takeBuffer(take, bpm) {
  if (take.beat) return renderBeat(take.beat, bpm);
  if (take.sound) return take.fit ? fittedSound(take.sound, bpm) : sounds.get(take.sound);
  const blob = await loadBlob(`take-${take.id}`);
  return blob && audioContext().decodeAudioData(await blob.arrayBuffer());
}

/** Načte chybějící vrstvy a znovu připraví ty, které se řídí tempem. */
const builtFor = new Map(); // id vrstvy → pro co je připravená
const buildKey = (take, bpm) => (take.beat || take.fit ? `tempo ${bpm}` : 'původní');
async function loadTakes() {
  const owner = song;
  const { bpm } = owner;
  for (const take of owner.takes) {
    const key = buildKey(take, bpm);
    if (buffers.has(take.id) && (isVoice(take) || builtFor.get(take.id) === key)) continue;
    try {
      const buffer = await takeBuffer(take, bpm);
      if (owner !== song || bpm !== song.bpm) return;
      if (!buffer) continue;
      buffers.set(take.id, buffer);
      builtFor.set(take.id, key);
      const spare = buffer.duration - 0.1;
      take.trimStart = Math.max(0, Math.min(take.trimStart, spare));
      take.trimEnd = Math.max(0, Math.min(take.trimEnd, spare - take.trimStart));
    } catch {
      // Chybějící záběr ohlásí drawMix.
    }
  }
  if (owner === song) drawMix();
}

/** Při změně tempa vestavěného beatu zůstanou vrstvy na stejných taktech. */
function retimeLayers(before, after) {
  if (before === after) return;
  const ratio = before / after;
  for (const take of song.takes) {
    if (isVoice(take)) continue;
    if (song.beat.type === 'drums') take.start = Math.max(0, song.offset + (take.start - song.offset) * ratio);
    if (take.beat || take.fit) {
      take.trimStart *= ratio;
      take.trimEnd *= ratio;
    }
  }
}

function changeBeat(beat) {
  song.beat = beat;
  song.offset = 0;
  song.synced = false;
  song.mix.from = 0;
  song.mix.to = null;
  save();
  return openBeat();
}

$('link-form').onsubmit = (e) => {
  e.preventDefault();
  const link = parseLink($('link').value);
  if (!link) return notice('Tenhle odkaz neznám. Vlož odkaz na video z YouTube nebo skladbu ze Spotify.');
  $('link').blur();
  changeBeat({ ...link, url: $('link').value.trim() });
};

$('use-drums').onclick = () => {
  $('link').value = '';
  changeBeat({ type: 'drums' });
};

/** Uloží soubor mezi nahrané beaty a zjistí jeho tempo. */
async function addBeatFile(file) {
  let buffer;
  try {
    buffer = await audioContext().decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('Tenhle soubor prohlížeč neumí přehrát. Zkus MP3, M4A nebo WAV.');
  }
  const found = detectTempo(toMono(buffer), buffer.sampleRate);
  const entry = {
    id: `file-${uid()}`,
    name: file.name.replace(/\.\w{2,4}$/, ''),
    extension: file.name.match(/\.(\w{2,4})$/)?.[1] ?? 'mp3',
    bpm: found?.bpm ?? null,
    offset: found?.offset ?? 0,
  };
  try {
    await saveBlob(entry.id, file);
  } catch {
    throw new Error('Beat se nevešel do paměti prohlížeče. Uvolni místo nebo zkus menší soubor.');
  }
  state.files.unshift(entry);
  save();
  return entry;
}

async function useFile(entry) {
  go('studio');
  const loading = changeBeat({ type: 'file', file: entry.id, name: entry.name, detected: entry.bpm });
  if (entry.bpm) {
    song.offset = entry.offset;
    song.synced = true;
    setBpm(entry.bpm);
  }
  await loading;
}

$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  const owner = song;
  drawSource('Poslouchám beat a počítám tempo…');
  try {
    const entry = await addBeatFile(file);
    if (owner === song) await useFile(entry);
  } catch (error) {
    drawSource();
    notice(error.message);
  }
};

$('my-beats').onclick = () => go('beaty');

function drawSource(status) {
  const { type, name, detected } = song.beat;
  $('source-note').textContent =
    status ??
    {
      drums: song.pattern ? 'Hraje tvůj beat z části Zvuky.' : 'Hraje vestavěný beat podle žánru. Upravíš ho v části Zvuky.',
      file: detected
        ? `${name}: vyšlo mi ${decimal(detected)} BPM. Když to sedí na půl nebo dvakrát, oprav to tlačítky ½× a 2×.`
        : `${name}: tempo se nepodařilo poznat, vyťukej ho.`,
      youtube: 'YouTube nedovoluje číst zvuk videa, takže tempo vyťukej. Pusť video a ťukej do rytmu.',
      spotify: 'Spotify tempo skladeb nepředává, takže ho vyťukej. Celou skladbu pustí jen přihlášeným, jinak hraje ukázka.',
    }[type];
  $('link').value = song.beat.url ?? '';
  $('text-beat').textContent = `Text se ukládá sám a hraje s beatem: ${beatLabel()}.`;
}

// --- Tempo, žánr, hustota ------------------------------------------------

let drumTimer;
function setBpm(value, manual = true) {
  if (!Number.isFinite(value)) return drawTempo();
  const next = Math.round(clampBpm(value) * 10) / 10;
  if (next !== song.bpm && song.takes.some(isVoice) && song.beat.type === 'drums')
    toast(`Hlas je nahraný v tempu ${decimal(song.bpm)} BPM, v novém tempu nebude sedět.`);
  retimeLayers(song.bpm, next);
  song.bpm = next;
  if (manual) song.bpmSet = true;
  save();
  drawTempo();
  drawLyrics();
  drawMix();
  clearTimeout(drumTimer);
  drumTimer = setTimeout(async () => {
    if (song.beat.type === 'drums' && !(await refreshDrums())) return;
    await loadTakes();
    engine.refresh();
  }, 150);
}

$('bpm').onchange = () => setBpm(parseFloat($('bpm').value.replace(',', '.')));
$('bpm-down').onclick = () => setBpm(song.bpm - 1);
$('bpm-up').onclick = () => setBpm(song.bpm + 1);
$('bpm-half').onclick = () => setBpm(song.bpm / 2);
$('bpm-double').onclick = () => setBpm(song.bpm * 2);

let taps = [];
let firstTapAt = null;
$('tap').onpointerdown = (e) => {
  e.preventDefault();
  tap();
};
$('tap').onclick = (e) => e.detail === 0 && tap(); // klávesnice
function tap() {
  const now = performance.now() / 1000;
  if (taps.length && now - taps.at(-1) > 2.5) taps = [];
  if (!taps.length) firstTapAt = player()?.playing() ? player().time() : null;
  taps.push(now);
  const bpm = tapTempo(taps.slice(-16));
  $('tap').textContent = bpm ? `${clampBpm(bpm)} BPM` : `Ještě ${4 - taps.length}×`;
  if (!bpm) return;
  if (firstTapAt !== null && song.beat.type !== 'drums') {
    song.offset = firstTapAt;
    song.synced = true;
  }
  setBpm(bpm);
}

function choices(host, options, key, after) {
  $(host).replaceChildren(
    ...Object.entries(options).map(([id, { name }]) =>
      el('button', {
        textContent: name,
        onclick: () => {
          song[key] = id;
          after();
          save();
          drawAll();
        },
        ariaPressed: String(song[key] === id),
      }),
    ),
  );
}

function drawTempo() {
  $('bpm').value = song.bpm;
  choices('genres', GENRES, 'genre', () => {
    song.kit = null;
    if (song.parts.every((p) => p.bars.every((b) => !b.trim())))
      song.parts = song.parts.map((p) => newPart(p.type, song.genre));
    setBpm(song.bpmSet ? song.bpm : GENRES[song.genre].bpm, false);
  });
  choices('density', DENSITY, 'density', () => {});
}

// --- Text ----------------------------------------------------------------

const PART_NAMES = { verse: 'Sloka', chorus: 'Refrén' };
let rows = []; // { part, index, node, area, count, beats, layout }
let focused = null; // rozepsaný řádek

const target = () => targetSyllables(song.bpm, song.genre, song.density);

function drawGuide() {
  const n = target();
  $('guide').textContent =
    `${GENRES[song.genre].name}, ${decimal(song.bpm)} BPM. Jeden řádek je jeden takt a trvá ` +
    `${decimal(barSeconds(song.bpm))} s. Napiš do něj ${n - 1} až ${n + 1} slabik.`;
}

function drawLyrics() {
  drawGuide();
  const numbers = {};
  rows = [];
  $('lyrics').replaceChildren(
    ...song.parts.map((part, partIndex) => {
      numbers[part.type] = (numbers[part.type] ?? 0) + 1;
      const node = el(
        'section.part',
        {},
        el(
          'div',
          {},
          el(
            'h3',
            {},
            `${PART_NAMES[part.type]} ${numbers[part.type]} `,
            el('span', { textContent: `${part.bars.length} taktů, obvykle ${GENRES[song.genre][part.type]}` }),
          ),
          el('button', { textContent: 'Smazat', onclick: () => deletePart(partIndex) }),
        ),
        ...part.bars.map((_, index) => makeRow(part, index)),
        el('button', {
          textContent: 'Přidat takt',
          onclick: () => {
            part.bars.push('');
            save();
            drawLyrics();
            focusRow(part, part.bars.length - 1);
          },
        }),
      );
      return node;
    }),
  );
  rows.forEach(drawRow);
  rows.forEach((r) => fitHeight(r.area));
  if (document.body.dataset.tab === 'live') drawLive();
}

function makeRow(part, index) {
  const number = rows.length;
  const row = { part, index, number };
  row.area = el('textarea', { rows: 1, value: part.bars[index], ariaLabel: `Takt ${number + 1}`, enterKeyHint: 'next' });
  row.count = el('span.count');
  row.beats = el('div.beats');
  row.node = el(
    'div.bar',
    {},
    el('button.go', {
      textContent: number + 1,
      ariaLabel: `Přehrát od taktu ${number + 1}`,
      onclick: () => !engine.recording() && player()?.seek(song.offset + number * barSeconds(song.bpm)),
    }),
    row.area,
    row.count,
    row.beats,
  );
  row.area.oninput = () => typed(row);
  row.area.onpaste = (e) => {
    const text = e.clipboardData.getData('text/plain');
    if (!/\n/.test(text)) return;
    e.preventDefault();
    row.area.setRangeText(text, row.area.selectionStart, row.area.selectionEnd, 'end');
    typed(row);
  };
  row.area.onfocus = () => {
    const before = focused;
    focused = row;
    if (before && before !== row) drawRow(before);
    rows.filter((r) => r !== row && !r.part.bars[r.index]).forEach(drawRow);
    drawRow(row);
  };
  row.area.onkeydown = (e) => {
    if (e.key === 'Backspace' && !row.area.value && part.bars.length > 1) {
      e.preventDefault();
      part.bars.splice(index, 1);
      save();
      drawLyrics();
      focusRow(part, Math.max(0, index - 1));
    }
  };
  rows.push(row);
  return row.node;
}

function focusRow(part, index) {
  const row = rows.find((r) => r.part === part && r.index === index);
  row?.area.focus();
  row?.area.setSelectionRange(row.area.value.length, row.area.value.length);
}

function fitHeight(area) {
  area.style.height = 'auto';
  if (area.scrollHeight) area.style.height = `${area.scrollHeight}px`;
}

function typed(row) {
  const { part, index, area } = row;
  save();
  if (!area.value.includes('\n')) {
    part.bars[index] = area.value;
    fitHeight(area);
    drawRow(row);
    return;
  }
  // Enter nebo vložený delší text: každý řádek patří do vlastního taktu.
  const raw = area.value.split(/\r?\n/);
  const lines = raw.length > 2 ? raw.filter((l) => l.trim()) : raw;
  if (!lines.length) lines.push('');
  part.bars[index] = lines[0].trimEnd();
  let at = index;
  for (const line of lines.slice(1)) {
    at++;
    if (at < part.bars.length && !part.bars[at].trim()) part.bars[at] = line;
    else part.bars.splice(at, 0, line);
  }
  drawLyrics();
  focusRow(part, at);
}

function drawRow(row) {
  const goal = target();
  const syllables = syllabify(row.part.bars[row.index], state.custom);
  const n = syllables.length;
  const rating = rateLine(n, goal);
  row.count.className = `count ${rating}`;
  row.count.textContent = {
    empty: `${goal} ${syllableWord(goal)}`,
    short: `ještě ${goal - n}`,
    fit: `${n} sedí`,
    long: `o ${n - goal} víc`,
  }[rating];

  row.layout = beatCounts(Math.max(n, goal));
  const firstEmpty = rows.find((r) => !r.part.bars[r.index].trim());
  if (!n && row !== focused && row !== firstEmpty) return row.beats.replaceChildren();
  let i = 0;
  row.beats.replaceChildren(
    ...row.layout.map((count) => {
      const beat = el('div.beat');
      for (let k = 0; k < count; k++, i++) {
        const s = syllables[i];
        const number = el('small', { textContent: i + 1 });
        beat.append(
          s
            ? el('button.syl', { ariaLabel: `${i + 1}. slabika ${s.text}, upravit slovo ${s.word}`, onclick: () => editWord(s.word) }, number, s.text)
            : el('span.syl.ghost', {}, number),
        );
      }
      return beat;
    }),
  );
}

function deletePart(index) {
  const owner = song;
  const [part] = song.parts.splice(index, 1);
  if (!song.parts.length) song.parts.push(newPart('verse', song.genre));
  save();
  drawLyrics();
  toast(`${PART_NAMES[part.type]} smazána.`.replace('Refrén smazána', 'Refrén smazán'), () => {
    owner.parts.splice(index, 0, part);
    save();
    drawLyrics();
  });
}

for (const type of ['verse', 'chorus']) {
  $(`add-${type}`).onclick = () => {
    const part = newPart(type, song.genre);
    song.parts.push(part);
    save();
    drawLyrics();
    focusRow(part, 0);
  };
}

// --- Živý text -----------------------------------------------------------------

const live = createLive($('live-lines'), (index) => seekTo(song.offset + index * barSeconds(song.bpm)));

function beatLabel() {
  const { type, name } = song.beat;
  if (type === 'file') return name;
  if (type === 'youtube') return 'video z YouTube';
  if (type === 'spotify') return 'skladba ze Spotify';
  return song.pattern ? 'tvůj beat ze studia' : `sada ${KITS[kitKey()].name}`;
}

function trailingEmpty(part) {
  let n = 0;
  while (n < part.bars.length && !part.bars.at(-1 - n).trim()) n++;
  return n;
}

function drawLive() {
  live.build(song.parts.flatMap((p) => p.bars), state.custom, target());
  $('live-lines').style.setProperty('--size', `${state.liveSize ?? 30}px`);
  // Prázdné takty na úplném konci nikoho nezdrží.
  const written = song.parts.findLastIndex((p) => p.bars.some((b) => b.trim()));
  $('drop-empty').hidden = !song.parts.slice(0, written).some(trailingEmpty);
}

function startLive() {
  showTab('live');
  if ($('play').disabled) return;
  const start = song.offset + live.first() * barSeconds(song.bpm);
  if (mixable()) return engine.playCounted(start);
  // U přehrávače YouTube a Spotify odpočet přidat nejde, začneme o takt dřív.
  seekTo(start - barSeconds(song.bpm));
  if (!player().playing()) player().toggle();
}
$('go-live').onclick = startLive;
$('pick-beat').onclick = () => go('beaty');
$('live-back').onclick = () => {
  if (!engine.recording()) player()?.stop();
  showTab('text');
};
for (const [id, by] of [['live-smaller', -4], ['live-bigger', 4]]) {
  $(id).onclick = () => {
    state.liveSize = Math.max(18, Math.min(62, (state.liveSize ?? 30) + by));
    save();
    $('live-lines').style.setProperty('--size', `${state.liveSize}px`);
  };
}
$('drop-empty').onclick = () => {
  const owner = song;
  const before = song.parts;
  song.parts = song.parts
    .map((p) => ({ ...p, bars: p.bars.slice(0, p.bars.length - trailingEmpty(p)) }))
    .filter((p) => p.bars.length);
  const redraw = () => {
    save();
    if (owner !== song) return;
    drawLyrics();
    drawMix();
  };
  redraw();
  toast('Prázdné takty jsou pryč, sloky jdou hned za sebou.', () => {
    owner.parts = before;
    redraw();
  });
};

$('title').oninput = () => {
  song.title = $('title').value;
  save();
  drawSongs();
};

$('copy').onclick = async () => {
  const text = song.parts
    .map((p) => [`[${PART_NAMES[p.type]}]`, ...p.bars.filter((b) => b.trim())])
    .filter((lines) => lines.length > 1)
    .map((lines) => lines.join('\n'))
    .join('\n\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Text je zkopírovaný.');
  } catch {
    toast('Kopírování prohlížeč nedovolil.');
  }
};

// Oprava dělení slova
let editing = '';
function editWord(word) {
  editing = word.toLowerCase();
  $('split').value = syllabify(editing, state.custom).map((s) => s.text).join('-');
  $('split-error').textContent = '';
  $('word').showModal();
}
$('split-cancel').onclick = () => $('word').close();
$('word').querySelector('form').onsubmit = (e) => {
  const value = $('split').value.trim().toLowerCase().replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (value.replaceAll('-', '') !== editing) {
    e.preventDefault();
    $('split-error').textContent = `Nech stejná písmena jako ve slově „${editing}“, přidej jen pomlčky.`;
    return;
  }
  state.custom[editing] = value;
  save();
  rows.forEach(drawRow);
};

// --- Skladba ---------------------------------------------------------------

function peaks(canvas, buffer, color) {
  const width = (canvas.width = 600);
  const height = (canvas.height = 100);
  const g = canvas.getContext('2d');
  const data = buffer.getChannelData(0);
  const size = data.length / width;
  const stride = Math.max(1, Math.floor(size / 60));
  g.fillStyle = color;
  for (let x = 0; x < width; x++) {
    let max = 0;
    for (let i = Math.floor(x * size); i < (x + 1) * size; i += stride) max = Math.max(max, Math.abs(data[i] || 0));
    const h = Math.max(2, max * height * 0.9);
    g.fillRect(x, (height - h) / 2, 1, h);
  }
}
const waves = new WeakMap();
/** Průběh zvuku, případně jen jeho část od–do (0 až 1). */
function wave(buffer, color, from = 0, to = 1) {
  if (!waves.has(buffer)) {
    const canvas = el('canvas');
    peaks(canvas, buffer, color);
    waves.set(buffer, canvas);
  }
  // Jeden zvuk může být ve skladbě víckrát, každý pás potřebuje vlastní kopii.
  const source = waves.get(buffer);
  const copy = el('canvas', { width: source.width, height: source.height });
  const { width, height } = source;
  copy.getContext('2d').drawImage(source, from * width, 0, Math.max(1, (to - from) * width), height, 0, 0, width, height);
  return copy;
}

const place = (node, from, to, total) => {
  node.style.left = `${(from / total) * 100}%`;
  node.style.width = `${Math.max(0, ((to - from) / total) * 100)}%`;
  return node;
};

function drawMix() {
  $('studio').hidden = !mixable();
  $('mix-note').textContent = mixable()
    ? song.takes.length
      ? 'Tažením po pásu nebo posuvníkem dole skladbu přetočíš.'
      : 'Nasaď si sluchátka a dole klepni na Nahrát hlas. Po čtyřech ťuknutích se rozjede beat a nahráváš.'
    : 'Do skladby jde spojit jen beat ze souboru nebo vestavěný beat. Zvuk z YouTube a Spotify aplikace číst nesmí, takže k němu můžeš psát a zkoušet, ale ne nahrávat. Soubor s beatem přidáš v části Beat.';
  if (!mixable()) return;
  drawLanes();
  drawLayerPicker();
  $('takes').replaceChildren(...song.takes.map((t) => drawTake(t)));
  for (const key of ['beat', 'voice', 'room']) $(`mix-${key}`).value = song.mix[key];
  $('mix-fade').checked = song.mix.fade;
}

function drawLanes() {
  const total = songLength() || 1;
  const { from } = song.mix;
  const to = songEnd();
  const beatLane = el('div.lane');
  if (beatBuffer) {
    if (song.beat.type === 'file') beatLane.append(place(wave(beatBuffer, '#ffd23f'), 0, beatBuffer.duration, total));
    else {
      // Smyčka se opakuje, stačí jednou jako vzor.
      const url = wave(beatBuffer, '#ffd23f').toDataURL();
      beatLane.style.background = `var(--raised) url(${url}) 0 0 / ${(beatBuffer.duration / total) * 100}% 100%`;
    }
  }
  $('lanes').replaceChildren(
    beatLane,
    ...liveTakes().map((take) => {
      const buffer = buffers.get(take.id);
      const span = takeSpan({ ...take, buffer });
      const clip = place(el(take.muted ? 'div.clip.muted' : 'div.clip'), span.from, span.to, total);
      const url = wave(buffer, '#17121c', take.trimStart / buffer.duration, 1 - take.trimEnd / buffer.duration).toDataURL();
      clip.style.backgroundImage = `url(${url})`;
      clip.style.backgroundSize = `${100 / (take.repeat ?? 1)}% 100%`;
      return el('div.lane', {}, clip);
    }),
  );
  $('timeline').querySelectorAll('.cut').forEach((n) => n.remove());
  $('timeline').append(place(el('div.cut'), 0, from, total), place(el('div.cut'), to, total, total));
  $('mix-from').max = $('mix-to').max = Math.ceil(total * 10) / 10;
  $('mix-from').value = from;
  $('mix-to').value = to;
  $('from-out').textContent = clockText(from);
  $('to-out').textContent = clockText(to);
  drawPosition(); // délka skladby se mohla změnit
}

function staleResult() {
  $('result').hidden = true;
}

function takeChanged() {
  save();
  staleResult();
  drawMix();
  engine.refresh();
}

function drawTake(take) {
  const buffer = buffers.get(take.id);
  const head = [
    el('strong', {
      textContent: takeName(take),
    }),
    el('button', { textContent: 'Smazat', onclick: () => deleteTake(take) }),
  ];
  if (!buffer)
    return el('div.take', {}, el('div', {}, ...head), el('p', { textContent: 'Tenhle záběr se v prohlížeči nenašel.' }));

  head.splice(1, 0, el('button', {
    textContent: take.muted ? 'Zapnout' : 'Vypnout',
    onclick: () => {
      take.muted = !take.muted;
      takeChanged();
    },
  }));
  const slider = (label, value, max, apply) => {
    const input = el('input', { type: 'range', min: 0, max, step: 0.01, value });
    input.setAttribute('value', value);
    input.value = value;
    input.oninput = () => apply(parseFloat(input.value), input);
    return el('label.slider', {}, label, input);
  };
  const trim = (key, other) => (value, input) => {
    take[key] = Math.min(value, Math.max(0, buffer.duration - take[other] - 0.1));
    input.value = take[key];
    save();
    staleResult();
    drawLanes();
    input.onchange = () => engine.refresh();
  };
  const move = (label, seconds) =>
    el('button', {
      textContent: label,
      onclick: () => {
        // Před začátek skladby se posunout nedá, přebytek se odřízne.
        const start = take.start + seconds();
        take.start = Math.max(0, start);
        if (start < 0) take.trimStart = Math.min(buffer.duration - take.trimEnd - 0.1, take.trimStart);
        takeChanged();
      },
    });
  const beat = () => 60 / song.bpm;
  return el(
    'div.take',
    {},
    el('div', {}, ...head),
    slider('Hlasitost', take.volume, 2, (v) => {
      take.volume = v;
      save();
      staleResult();
      engine.updateLevels();
    }),
    el(
      'div.shift',
      {},
      el('span', { textContent: `Posun v čase, začíná v ${decimal(take.start, 2)} s` }),
      move('− doba', () => -beat()),
      move('− 20 ms', () => -0.02),
      move('+ 20 ms', () => 0.02),
      move('+ doba', beat),
    ),
    isVoice(take) ? '' : layerTools(take, buffer),
    slider('Uříznout začátek', take.trimStart, buffer.duration, trim('trimStart', 'trimEnd')),
    slider('Uříznout konec', take.trimEnd, buffer.duration, trim('trimEnd', 'trimStart')),
  );
}

/** Nejbližší místo na mřížce skladby po `beats` dobách. */
function snap(time, beats) {
  const unit = (60 / song.bpm) * beats;
  const n = Math.round((time - song.offset) / unit);
  return song.offset + Math.max(Math.ceil(-song.offset / unit), n) * unit;
}

/** Smyčky a beaty patří na začátek taktu, jednotlivé údery na šestnáctinu. */
function alignTake(take) {
  if (isVoice(take)) return;
  if (take.sound) take.fit = roleOf(take.sound, state.sounds) === 'loop';
  const whole = take.beat || take.fit;
  if (whole) take.trimStart = take.trimEnd = 0;
  take.start = Math.max(0, snap(take.start + take.trimStart, whole ? 4 : 0.25) - take.trimStart);
}

async function layersChanged() {
  await loadTakes();
  takeChanged();
}

function layerTools(take, buffer) {
  const repeat = take.repeat ?? 1;
  const set = (n) => {
    take.repeat = Math.max(1, Math.min(200, n));
    takeChanged();
  };
  const own = state.sounds.some((s) => s.id === take.sound);
  return el(
    'div.shift',
    {},
    el('span', { textContent: `Hraje ${repeat}× za sebou` }),
    el('button', { textContent: '−', ariaLabel: 'Méně opakování', onclick: () => set(repeat - 1) }),
    el('button', { textContent: '+', ariaLabel: 'Víc opakování', onclick: () => set(repeat + 1) }),
    el('button', {
      textContent: 'Do konce',
      onclick: () => {
        take.repeat = 1;
        const view = { ...take, buffer };
        set(Math.round((songLength() - takeSpan(view).from) / passLength(view)));
      },
    }),
    el('button', {
      textContent: 'Srovnat',
      onclick: () => {
        alignTake(take);
        layersChanged();
        toast(take.beat || take.fit ? 'Srovnáno na začátek taktu a do tempa.' : 'Srovnáno do rytmu.');
      },
    }),
    own
      ? el('button', {
          textContent: 'Délka podle tempa',
          ariaPressed: String(Boolean(take.fit)),
          onclick: () => {
            take.fit = !take.fit;
            take.trimStart = take.trimEnd = 0;
            layersChanged();
          },
        })
      : '',
  );
}

/** Přidá vrstvu na aktuální místo a rovnou ji srovná do rytmu. */
async function addLayer(source) {
  const owner = song;
  const take = { id: uid(), ...source, start: Math.max(0, engine.time()), trimStart: 0, trimEnd: 0, repeat: 1, volume: 0.8, muted: false };
  try {
    if (take.sound) await sounds.get(take.sound); // zjistí i roli
    if (owner !== song) return;
    alignTake(take);
    const { bpm } = song;
    const buffer = await takeBuffer(take, bpm);
    if (owner !== song) return;
    buffers.set(take.id, buffer);
    builtFor.set(take.id, buildKey(take, bpm));
  } catch (error) {
    return toast(error.message || 'Vrstvu se nepodařilo přidat.');
  }
  song.takes.push(take);
  await layersChanged();
  toast(`${takeName(take)}: vloženo na ${clockText(take.start)} a srovnáno do rytmu.`);
}

function drawLayerPicker() {
  $('layer-beats').replaceChildren(
    ...state.beats.map((beat) =>
      el('button', { textContent: beat.name, onclick: () => addLayer({ beat: { name: beat.name, ...copyBeat(beat) } }) }),
    ),
  );
  $('layer-note').textContent = state.beats.length
    ? 'Vrstvy hrají zároveň s beatem i hlasem. Klepni na uložený beat, nebo přidej zvukový soubor.'
    : 'Vrstvy hrají zároveň s beatem i hlasem. Beaty, které si uložíš v části Zvuky, se objeví tady.';
  $('align-all').hidden = song.takes.every(isVoice);
}

$('align-all').onclick = () => {
  song.takes.forEach(alignTake);
  layersChanged();
  toast('Všechny zvuky a beaty jsou srovnané do rytmu. Hlas zůstal, kde byl.');
};

$('layer-file').onchange = async () => {
  const [id] = await importSounds($('layer-file'));
  if (id) addLayer({ sound: id });
};

function deleteTake(take, owner = song) {
  const index = owner.takes.indexOf(take);
  owner.takes.splice(index, 1);
  const redraw = () => {
    if (owner === song) takeChanged();
    else save();
    pages.refresh();
  };
  redraw();
  toast(
    isVoice(take) ? 'Záběr smazán.' : 'Vrstva smazána.',
    () => {
      owner.takes.splice(index, 0, take);
      redraw();
      if (owner === song) loadTakes();
    },
    () => {
      buffers.delete(take.id);
      if (isVoice(take)) deleteBlob(`take-${take.id}`).catch(() => {});
    },
  );
}

for (const key of ['beat', 'voice', 'room']) {
  $(`mix-${key}`).oninput = (e) => {
    song.mix[key] = parseFloat(e.target.value);
    save();
    staleResult();
    engine.updateLevels();
  };
}
$('mix-from').oninput = (e) => {
  song.mix.from = Math.min(parseFloat(e.target.value), songEnd() - 0.5);
  save();
  staleResult();
  drawLanes();
};
$('mix-to').oninput = (e) => {
  const to = Math.max(parseFloat(e.target.value), song.mix.from + 0.5);
  song.mix.to = to >= songLength() - 0.05 ? null : to;
  save();
  staleResult();
  drawLanes();
};
$('mix-fade').onchange = (e) => {
  song.mix.fade = e.target.checked;
  save();
  staleResult();
};

let draggingTimeline = false;
const playheadAt = (share) => ($('playhead').style.left = `${Math.min(1, Math.max(0, share)) * 100}%`);
onScrub($('timeline'), {
  enabled: () => !engine.recording(),
  onMove: (share) => {
    draggingTimeline = true;
    playheadAt(share);
  },
  onDrop: (share) => {
    draggingTimeline = false;
    if (share === null) drawPosition();
    else seekTo(share * songLength());
  },
});

const toWav = (buffer) => encodeWav(channelsOf(buffer), buffer.sampleRate);
/** Z AudioBufferu nebo uložené nahrávky udělá MP3. */
async function toMp3(audio) {
  const buffer = audio instanceof Blob ? await audioContext().decodeAudioData(await audio.arrayBuffer()) : audio;
  return encodeMp3(channelsOf(buffer), buffer.sampleRate);
}

/** Uloží hotovou skladbu do seznamu; vrátí false, když se nevejde. */
async function keepTrack(blob, name, format, seconds) {
  const track = { id: uid(), name, format, seconds, created: Date.now() };
  try {
    await saveBlob(`track-${track.id}`, blob);
  } catch {
    return false;
  }
  state.tracks.unshift(track);
  saveNow();
  return true;
}

async function exportSong(button, format) {
  if (engine.recording() || !beatBuffer) return;
  engine.stop();
  const label = button.textContent;
  $('export').disabled = $('export-wav').disabled = true;
  button.textContent = 'Skládám…';
  try {
    const buffer = await renderSong(project(), song.mix.from, songEnd(), song.mix.fade);
    const name = song.title.trim() || 'Skladba';
    const blob = format === 'mp3' ? await toMp3(buffer) : toWav(buffer);
    const kept = await keepTrack(blob, name, format, buffer.duration);
    offerBlob($('result'), blob, `${fileName(name, 'Skladba')}.${format}`, {
      note: kept ? 'Hotovo. Skladba je i na hlavní straně v Hotových skladbách.' : 'Hotovo, ale do paměti prohlížeče se skladba nevešla. Ulož si ji hned.',
    });
  } catch {
    notice('Skladbu se nepodařilo vytvořit. Zkus ji zkrátit nebo zavřít jiné aplikace.');
  }
  $('export').disabled = $('export-wav').disabled = false;
  button.textContent = label;
}
$('export').onclick = () => exportSong($('export'), 'mp3');
$('export-wav').onclick = () => exportSong($('export-wav'), 'wav');

// --- Zvuky a vlastní beat ----------------------------------------------------

const OWN = 'Moje';
let category = '808';
let picked = null; // zvolený zvuk z galerie
let page = 0; // zobrazený takt beatu
let openTrack = null; // řada s rozbaleným nastavením
let litStep = -1;
let stepButtons = []; // { node, step } pro rozsvěcení při hraní

async function hear(id, volume, pitch, fit) {
  try {
    playSample(await (fit ? fittedSound(id, song.bpm, pitch) : sounds.get(id)), volume, pitch);
  } catch (error) {
    toast(error.message || 'Zvuk se nepodařilo přehrát.');
  }
}

function drawSounds() {
  $('sounds-note').textContent = mixable()
    ? 'Klepnutím si zvuk poslechneš a vybereš.'
    : 'Klepnutím si zvuk poslechneš. K odkazu z YouTube nebo Spotify ho přidat nejde, na to zvol v části Beat vestavěný beat nebo soubor.';
  $('categories').replaceChildren(
    ...[...Object.keys(GALLERY), OWN].map((name) =>
      el('button', {
        textContent: name,
        ariaPressed: String(name === category),
        onclick: () => {
          category = name;
          picked = null;
          const { scrollLeft } = $('categories');
          drawSounds();
          $('categories').scrollLeft = scrollLeft;
        },
      }),
    ),
  );
  const shown = GALLERY[category] ?? state.sounds;
  $('pads').replaceChildren(
    ...shown.map(({ id, name }) =>
      el('button', {
        textContent: name,
        ariaPressed: String(id === picked),
        onclick: () => {
          hear(id);
          picked = id;
          drawSounds();
        },
      }),
    ),
  );
  if (!shown.length)
    $('pads').replaceWith(el('p', { id: 'pads', textContent: 'Sem si přidáš zvuky stažené z internetu nebo vlastní nahrávky.' }));
  else if ($('pads').tagName === 'P') {
    $('pads').replaceWith(el('div', { id: 'pads' }));
    return drawSounds();
  }
  $('picked').hidden = !picked;
  $('picked-name').textContent = picked ? soundName(picked, state.sounds) : '';
  $('to-beat').hidden = song.beat.type !== 'drums';
  $('to-song').hidden = !mixable();
  $('delete-sound').hidden = category !== OWN;
  $('sequencer').hidden = song.beat.type !== 'drums';
  drawBeat();
}

/** Změní beat; první úprava si ze sady udělá vlastní kopii. */
function editBeat(change) {
  song.pattern ??= copyBeat(currentBeat());
  change(song.pattern);
  beatChanged();
}

let swapTimer;
function beatChanged() {
  save();
  staleResult();
  drawBeat();
  drawSource();
  clearTimeout(swapTimer);
  const owner = song;
  swapTimer = setTimeout(async () => {
    if (owner !== song || song.beat.type !== 'drums' || !(await refreshDrums())) return;
    engine.swapBeat();
    drawTransport();
    drawMix();
  }, 60);
}

function replaceBeat(pattern, message) {
  const owner = song;
  const before = song.pattern;
  song.pattern = pattern;
  page = 0;
  openTrack = null;
  beatChanged();
  if (before)
    toast(message, () => {
      owner.pattern = before;
      if (owner === song) beatChanged();
      else save();
    });
}

function drawBeat() {
  const beat = currentBeat();
  const total = beatSteps(beat);
  page = Math.min(page, total / 16 - 1);
  $('kits').replaceChildren(
    ...Object.entries(KITS).map(([key, kit]) =>
      el('button', {
        textContent: kit.name,
        onclick: () => {
          song.kit = key;
          replaceBeat(copyBeat(kit), `Sada ${kit.name} nahradila tvůj beat.`);
        },
      }),
    ),
  );
  const pages = [0, 1, 2, 3].slice(0, total / 16).map((n) =>
    el('button', {
      textContent: `Takt ${n + 1}`,
      ariaPressed: String(n === page),
      onclick: () => {
        page = n;
        drawBeat();
      },
    }),
  );
  if (total < 64)
    pages.push(
      el('button', {
        textContent: total === 16 ? 'Na 2 takty' : 'Na 4 takty',
        onclick: () => {
          page = total / 16;
          editBeat((b) => b.tracks.forEach((t) => (t.steps = t.steps.repeat((total * 2) / t.steps.length))));
        },
      }),
    );
  if (total > 16)
    pages.push(
      el('button', {
        textContent: 'Zkrátit',
        onclick: () => {
          const { tracks } = copyBeat(beat);
          tracks.forEach((t) => (t.steps = t.steps.slice(0, total / 2)));
          song.pattern ??= copyBeat(beat);
          replaceBeat({ tracks }, 'Druhá půlka beatu je pryč.');
        },
      }),
    );
  $('pages').replaceChildren(...pages);
  $('arrange').disabled = !beat.tracks.length;
  $('save-beat').querySelector('button').disabled = !beat.tracks.length;
  stepButtons = [];
  litStep = -1;
  $('tracks').replaceChildren(...beat.tracks.map((track, i) => drawTrack(track, i, total)));
}

function drawTrack(track, index, total) {
  const name = soundName(track.sound, state.sounds);
  const steps = el('div.steps');
  for (let i = 0; i < 16; i++) {
    const step = page * 16 + i;
    const node = el('button', {
      ariaLabel: `${name}, krok ${i + 1}`,
      ariaPressed: String(track.steps[step % track.steps.length] === 'x'),
      onclick: () => {
        if (!player()?.playing() && track.steps[step % track.steps.length] !== 'x') hear(track.sound, track.volume, track.pitch, track.fit);
        editBeat((b) => {
          const own = b.tracks[index];
          const cells = [...own.steps.padEnd(total, own.steps)];
          cells[step] = cells[step] === 'x' ? '.' : 'x';
          own.steps = cells.join('');
        });
      },
    });
    stepButtons.push({ node, step });
    steps.append(node);
  }
  const open = openTrack === index;
  const row = el(
    'div.track',
    {},
    el(
      'button',
      {
        ariaExpanded: String(open),
        onclick: () => {
          if (!open) hear(track.sound, track.volume, track.pitch, track.fit);
          openTrack = open ? null : index;
          drawBeat();
        },
      },
      name,
      el('span', { textContent: open ? 'Zavřít' : 'Upravit' }),
    ),
    steps,
  );
  if (open) row.append(trackSettings(track, index));
  return row;
}

function trackSettings(track, index) {
  const volume = el('input', { type: 'range', min: 0, max: 1.2, step: 0.01 });
  volume.value = track.volume;
  volume.onchange = () => editBeat((b) => (b.tracks[index].volume = parseFloat(volume.value)));
  const tone = (label, by) =>
    el('button', {
      textContent: label,
      ariaLabel: by > 0 ? 'Výš o půltón' : 'Níž o půltón',
      onclick: () => {
        const pitch = Math.max(-24, Math.min(24, track.pitch + by));
        editBeat((b) => (b.tracks[index].pitch = pitch));
        hear(track.sound, track.volume, pitch, track.fit);
      },
    });
  return el(
    'div.settings',
    {},
    el('label.slider', {}, 'Hlasitost', volume),
    el('div.tone', {}, el('span', { textContent: `Výška tónu ${track.pitch > 0 ? '+' : ''}${track.pitch}` }), tone('−', -1), tone('+', 1)),
    el('button', {
      textContent: 'Navrhnout rytmus',
      onclick: () =>
        editBeat((b) => (b.tracks[index].steps = suggestSteps(roleOf(track.sound, state.sounds), kitKey(), beatSteps(b)))),
    }),
    state.sounds.some((s) => s.id === track.sound)
      ? el('button', {
          textContent: 'Přizpůsobit délku tempu',
          ariaPressed: String(Boolean(track.fit)),
          onclick: () => editBeat((b) => (b.tracks[index].fit = !track.fit)),
        })
      : '',
    el('button', {
      textContent: 'Odebrat z beatu',
      onclick: () => {
        const { tracks } = copyBeat(currentBeat());
        tracks.splice(index, 1);
        song.pattern ??= copyBeat(currentBeat());
        replaceBeat({ tracks }, `${soundName(track.sound, state.sounds)} je pryč z beatu.`);
      },
    }),
  );
}

$('to-beat').onclick = async () => {
  const owner = song;
  const sound = picked;
  let bars = 1;
  try {
    const buffer = await sounds.get(sound);
    if (roleOf(sound, state.sounds) === 'loop') bars = planFit(toMono(buffer), buffer.sampleRate, song.bpm).bars;
  } catch (error) {
    return toast(error.message);
  }
  if (owner !== song) return;
  const role = roleOf(sound, state.sounds);
  editBeat((b) => {
    // Delší smyčce se beat přizpůsobí, nejvýš na 4 takty.
    const total = Math.max(beatSteps(b), bars > 2 ? 64 : bars > 1 ? 32 : 16);
    b.tracks.forEach((t) => (t.steps = t.steps.repeat(total / t.steps.length)));
    b.tracks.push({ sound, steps: suggestSteps(role, kitKey(), total), volume: suggestedVolume(role), pitch: 0, fit: role === 'loop' });
  });
  $('tracks').lastElementChild.scrollIntoView({ block: 'center' });
  toast(
    role === 'loop'
      ? `Smyčka je v beatu a přizpůsobil jsem ji tempu ${decimal(song.bpm)} BPM.`
      : 'Zvuk je v beatu i s navrženým rytmem. Políčka si můžeš upravit.',
  );
};

$('to-song').onclick = () => addLayer({ sound: picked });

$('arrange').onclick = () => {
  const beat = currentBeat();
  song.pattern ??= copyBeat(beat);
  replaceBeat(arrange(beat, kitKey(), state.sounds), `Beat je srovnaný do rytmu ${KITS[kitKey()].name}.`);
};

// Uložené beaty
$('save-beat').onsubmit = (e) => {
  e.preventDefault();
  const name = $('beat-name').value.trim() || `Beat ${state.beats.length + 1}`;
  state.beats.unshift({ id: uid(), name, bpm: song.bpm, ...copyBeat(currentBeat()) });
  $('beat-name').value = '';
  $('beat-name').blur();
  saveNow();
  drawMix();
  if (!saveFailed) toast(`${name} je uložený. Najdeš ho v Nahraných beatech.`);
};

async function renderBeatSong(beat, bars) {
  const loop = await renderBeat(beat, beat.bpm);
  const plain = { beat: loop, loop: true, takes: [], mix: { beat: 0.9, voice: 0, room: 0 } };
  return renderSong(plain, 0, bars * barSeconds(beat.bpm), false);
}

function useBeat(beat) {
  go('studio');
  showTab('sounds');
  song.pattern ??= copyBeat(currentBeat());
  if (song.beat.type !== 'drums') changeBeat({ type: 'drums' });
  replaceBeat(copyBeat(beat), `${beat.name} nahradil rozdělaný beat.`);
  // Ve skladbě, kde už něco je, zůstane její tempo.
  if (!song.takes.length) setBpm(beat.bpm);
}

/** Smaže věc ze seznamu s možností vrátit; `key` je její uložený zvuk. */
function remove(list, thing, message, key) {
  const index = list.indexOf(thing);
  list.splice(index, 1);
  const redraw = () => {
    save();
    pages.refresh();
    drawMix();
  };
  redraw();
  toast(
    message,
    () => {
      list.splice(index, 0, thing);
      redraw();
    },
    () => key && deleteBlob(key).catch(() => {}),
  );
}

function removeFile(entry) {
  const user = state.songs.find((s) => s.beat.file === entry.id);
  if (user) return toast(`Tenhle beat používá text „${user.title.trim() || 'Bez názvu'}“, nejdřív mu zvol jiný.`);
  remove(state.files, entry, `${entry.name} je smazaný.`, entry.id);
}

$('clear-beat').onclick = () => {
  song.pattern ??= copyBeat(currentBeat());
  replaceBeat({ tracks: [] }, 'Beat je prázdný. Vyber zvuk a přidej ho.');
};

/** Uloží vybrané soubory mezi vlastní zvuky a vrátí jejich id. */
async function importSounds(input) {
  const files = [...input.files];
  input.value = '';
  const added = [];
  for (const file of files) {
    try {
      const buffer = prepareOwn(await audioContext().decodeAudioData(await file.arrayBuffer()));
      const id = `own-${uid()}`;
      await saveBlob(`sound-${id}`, file);
      sounds.put(id, buffer);
      const role = guessRole(toMono(buffer), buffer.sampleRate, LOOP_SECONDS);
      state.sounds.push({ id, name: file.name.replace(/\.[^.]+$/, ''), role });
      added.push(id);
    } catch {
      // Nenačtené soubory se spočítají níž.
    }
  }
  save();
  const failed = files.length - added.length;
  if (failed) toast(`Nepodařilo se načíst: ${failed}. Zkus MP3, M4A nebo WAV.`);
  else if (files.length) toast('Přidáno mezi tvoje zvuky.');
  return added;
}

$('own-sound').onchange = async () => {
  const added = await importSounds($('own-sound'));
  if (added.length) {
    category = OWN;
    picked = added.at(-1);
  }
  drawSounds();
};

$('delete-sound').onclick = () => {
  const id = picked;
  const uses = (beat) => beat?.tracks.some((t) => t.sound === id);
  const used = state.songs.some((s) => uses(s.pattern) || s.takes.some((t) => t.sound === id || uses(t.beat))) || state.beats.some(uses);
  if (used) return toast('Tenhle zvuk používáš v některém textu nebo uloženém beatu, nejdřív ho odeber tam.');
  const index = state.sounds.findIndex((s) => s.id === id);
  const [gone] = state.sounds.splice(index, 1);
  picked = null;
  save();
  drawSounds();
  toast(
    `Zvuk ${gone.name} smazán.`,
    () => {
      state.sounds.splice(index, 0, gone);
      save();
      drawSounds();
    },
    () => {
      sounds.forget(id);
      deleteBlob(`sound-${id}`).catch(() => {});
    },
  );
};

// --- Ovládání dole -----------------------------------------------------------

const playLength = () => (mixable() ? songLength() : (external?.length() ?? 0));
function seekTo(time) {
  if (engine.recording()) return;
  // Úplný konec by skladbu hned ukončil.
  player()?.seek(Math.max(0, Math.min(time, playLength() - 0.1)));
}
const songBar = seekBar('Poloha ve skladbě', seekTo);
$('seek').replaceWith(Object.assign(songBar.node, { id: 'seek' }));

function drawTransport() {
  const live = engine.recording();
  const playing = player()?.playing() ?? false;
  $('play').textContent = playing && !live ? 'Zastavit' : 'Pustit';
  $('play').disabled = live || (mixable() ? !beatBuffer : !external);
  $('rec').textContent = live ? 'Dokončit nahrávání' : 'Nahrát hlas';
  $('rec').classList.toggle('live', live);
  for (const id of ['songs', 'new-song', 'delete-song', 'use-drums', 'file', 'export', 'bpm', 'bpm-up', 'bpm-down', 'bpm-half', 'bpm-double', 'tap', 'to-song', 'export-wav', 'layer-file'])
    $(id).disabled = live;
  $('link-form').querySelector('button').disabled = live;
  $('text-start').disabled = live || !playing;
  songBar.input.disabled = live;
  keepAwake(playing && document.body.dataset.tab === 'live');
  $('genres').inert = $('density').inert = $('sequencer').inert = live;
  if (playing) requestAnimationFrame(tick);
  else drawPosition();
}

$('play').onclick = () => {
  // Od začátku střihu, když se stojí před ním nebo za koncem.
  if (mixable() && !engine.playing() && (engine.time() < song.mix.from || engine.time() >= songEnd())) engine.seek(song.mix.from);
  player()?.toggle();
};

$('text-start').onclick = () => {
  const t = player().time();
  const beat = 60 / song.bpm;
  // Když už známe doby, přichytíme se na nejbližší.
  song.offset = song.synced || song.beat.type === 'drums' ? Math.max(0, song.offset + Math.round((t - song.offset) / beat) * beat) : t;
  save();
  drawMix();
  toast('Od téhle chvíle zvýrazňuju první takt.');
};

$('rec').onclick = async () => {
  if (engine.recording()) return finishTake();
  if (!mixable()) {
    showTab('mix');
    return toast('K beatu z odkazu nahrávat nejde. Nahraj beat jako soubor.');
  }
  if (!beatBuffer) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    return notice('Tenhle prohlížeč neumí nahrávat. Otevři aplikaci v Safari nebo Chrome.');
  notice();
  try {
    await engine.record();
  } catch (error) {
    notice(
      error.name === 'NotAllowedError'
        ? 'Aplikace nemá povolený mikrofon. Povol ho v nastavení prohlížeče a zkus to znovu.'
        : 'Mikrofon se nepodařilo spustit. Zkontroluj, že ho nepoužívá jiná aplikace.',
    );
  }
};

const newVoice = (start, seconds) => ({ id: uid(), start, seconds, trimStart: 0, trimEnd: 0, repeat: 1, volume: 1, muted: false });

/** Hotový vokál ze souboru přidá do otevřeného textu. */
async function addVoice(file) {
  const owner = song;
  let buffer;
  try {
    buffer = await audioContext().decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('Tenhle soubor prohlížeč neumí přehrát. Zkus MP3, M4A nebo WAV.');
  }
  const take = { ...newVoice(owner.offset, buffer.duration), name: file.name.replace(/\.\w{2,4}$/, '') };
  try {
    await saveBlob(`take-${take.id}`, file);
  } catch {
    throw new Error('Vokál se nevešel do paměti prohlížeče.');
  }
  buffers.set(take.id, buffer);
  owner.takes.push(take);
  save();
  if (owner === song) drawMix();
  toast(`${take.name}: přidáno do textu „${owner.title.trim() || 'Bez názvu'}“.`);
}

async function finishTake() {
  const owner = song;
  const result = engine.finishRecording();
  if (!result) return toast('Nic se nenahrálo.');
  const buffer = await audioContext().decodeAudioData(await result.blob.arrayBuffer());
  const take = newVoice(result.start, buffer.duration);
  buffers.set(take.id, buffer);
  owner.takes.push(take);
  let kept = true;
  try {
    await saveBlob(`take-${take.id}`, result.blob);
  } catch {
    kept = false;
  }
  saveNow();
  staleResult();
  drawMix();
  if (document.body.dataset.tab !== 'live') showTab('mix');
  toast(kept ? 'Nahráno. Poslechni si to tlačítkem Pustit.' : 'Nahráno, ale do paměti prohlížeče se to nevešlo. Vytvoř skladbu hned, jinak o hlas přijdeš.');
}

// Rozsvěcení dob a slabik podle polohy v beatu
let lit = { row: null, chip: null };
function drawPosition() {
  const source = player();
  const playing = source?.playing() ?? false;
  const countIn = mixable() ? engine.countIn() : 0;
  const countBeats = Math.ceil((countIn * song.bpm) / 60);
  // Během odpočtu stojíme na místě, odkud se začne.
  const t = (source?.time() ?? 0) + countIn;
  const position = (t - song.offset) / barSeconds(song.bpm);
  const inBar = position - Math.floor(position);
  const beat = Math.floor(inBar * 4);
  [...$('lights').children].forEach((light, i) => light.classList.toggle('on', playing && i === (countIn ? (4 - countBeats) % 4 : beat)));
  songBar.show(t, playLength(), countBeats ? `Za ${countBeats}` : clockText(t));
  if (!draggingTimeline) playheadAt(t / (songLength() || 1));

  if (document.body.dataset.tab === 'live') {
    const rest = live.show(position);
    $('live-count').textContent = countBeats ? `Začínáš za ${countBeats}` : rest ? `Začínáš za ${rest}` : '';
  }

  const row = playing && !countIn ? (rows[Math.floor(position + 1e-6)] ?? null) : null;
  let chip = null;
  if (row) {
    const group = row.beats.children[beat];
    chip = group?.children[Math.floor((inBar * 4 - beat) * group.children.length)] ?? null;
  }
  if (row !== lit.row) {
    lit.row?.node.classList.remove('now');
    row?.node.classList.add('now');
    if (row?.node.offsetParent && !$('lyrics').contains(document.activeElement)) {
      const box = row.node.getBoundingClientRect();
      if (box.top < 60 || box.bottom > innerHeight - 200) row.node.scrollIntoView({ block: 'center' });
    }
  }
  if (chip !== lit.chip) {
    lit.chip?.classList.remove('on');
    chip?.classList.add('on');
  }
  lit = { row, chip };

  const step = playing && song.beat.type === 'drums' && !countIn ? Math.floor((t * song.bpm) / 15 + 1e-6) % beatSteps(currentBeat()) : -1;
  if (step !== litStep) {
    litStep = step;
    stepButtons.forEach((b) => b.node.classList.toggle('on', b.step === step));
  }
  return playing;
}
let ticking = false;
function tick() {
  if (ticking) return;
  ticking = true;
  const loop = () => {
    if (drawPosition()) requestAnimationFrame(loop);
    else ticking = false;
  };
  loop();
}

// --- Texty a záložky ----------------------------------------------------------

function drawSongs() {
  $('songs').replaceChildren(
    ...state.songs.map((s) => el('option', { value: s.id, textContent: s.title.trim() || 'Bez názvu', selected: s === song })),
  );
}

let openedSong = null; // text, který má ve studiu načtený beat a vrstvy
function openSong(next) {
  song = next;
  focused = null;
  taps = [];
  $('tap').textContent = 'Ťukej do rytmu';
  staleResult();
  saveNow();
  dropPlayers();
  openedSong = null;
  drawAll();
  if (view === 'studio') loadStudio();
}

function loadStudio() {
  if (openedSong === song) return;
  openedSong = song;
  openBeat();
  loadTakes();
}

$('songs').onchange = () => openSong(state.songs.find((s) => s.id === $('songs').value));
function createSong() {
  const next = newSong('');
  state.songs.unshift(next);
  openSong(next);
  showTab('text');
  go('studio');
  $('title').focus();
}
$('new-song').onclick = createSong;
$('delete-song').onclick = () => {
  deleteSong(song);
  go('texty');
};

function deleteSong(gone) {
  const index = state.songs.indexOf(gone);
  state.songs.splice(index, 1);
  if (!state.songs.length) state.songs.push(newSong(''));
  if (gone === song) openSong(state.songs[Math.min(index, state.songs.length - 1)]);
  const redraw = () => {
    save();
    drawSongs();
    pages.refresh();
  };
  redraw();
  toast(
    `Text „${gone.title.trim() || 'Bez názvu'}“ smazán.`,
    () => {
      state.songs.splice(index, 0, gone);
      redraw();
    },
    () => {
      for (const take of gone.takes) {
        buffers.delete(take.id);
        deleteBlob(`take-${take.id}`).catch(() => {});
      }
    },
  );
}

// --- Strany -------------------------------------------------------------------

let view = 'domu';
const pages = createPages({
  state,
  current: () => song,
  isVoice,
  takeName,
  toast,
  save,
  openInStudio: (next, tab) => {
    if (next !== song) openSong(next);
    showTab(tab);
    go('studio');
  },
  createSong,
  deleteSong,
  deleteTake,
  addVoice,
  addBeatFile,
  useFile,
  removeFile,
  useBeat,
  renderBeatSong,
  remove,
  toMp3,
  toWav,
});

/** Strana je v adrese, aby fungovalo tlačítko a gesto zpět. */
function go(next) {
  if (location.hash !== `#${next}`) location.hash = next;
  showView();
}

function showView() {
  const wanted = location.hash.slice(1);
  const next = wanted === 'studio' || pages.has(wanted) ? wanted : 'domu';
  if (next === view && document.body.dataset.view) return;
  if (view === 'studio') {
    // Nic nesmí hrát ani nahrávat na straně, která není vidět.
    if (engine.recording()) finishTake().then(pages.refresh);
    player()?.stop();
    stopSamples();
  }
  view = next;
  document.body.dataset.view = next === 'studio' || next === 'domu' ? next : 'seznam';
  notice();
  if (next === 'studio') {
    pages.show('studio');
    $('title').value = song.title;
    drawSongs();
    drawMix();
    loadStudio();
    showTab(document.body.dataset.tab);
  } else pages.show(next);
  scrollTo(0, 0);
}
addEventListener('hashchange', showView);
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));

function showTab(name) {
  document.body.dataset.tab = name;
  document.querySelectorAll('#tabs button').forEach((b) => (b.ariaPressed = String(b.dataset.tab === name)));
  if (name === 'text') rows.forEach((r) => fitHeight(r.area)); // skrytá pole nemají výšku
  if (name === 'live') {
    drawLive();
    scrollTo(0, 0);
    drawPosition();
  }
}
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
addEventListener('resize', () => rows.forEach((r) => fitHeight(r.area)));

function drawAll() {
  drawSongs();
  $('title').value = song.title;
  drawTempo();
  drawLyrics();
  drawMix();
  drawSource();
  drawSounds();
  drawTransport();
}

// Zvukům z dřívějška doplní roli, podle které se srovnávají.
Promise.allSettled(state.sounds.filter((s) => !s.role).map((s) => sounds.get(s.id))).then(save);

document.body.dataset.tab = 'text';
drawAll();
showTab('text');
showView();

import { syllabify } from './syllables.js';
import { GENRES, DENSITY, barSeconds, beatCounts, clampBpm, rateLine, targetSyllables } from './flow.js';
import { detectTempo, tapTempo } from './tempo.js';
import { parseLink, spotifySource, youtubeSource } from './sources.js';
import { KITS, beatSteps, copyBeat, renderDrums } from './drums.js';
import { GALLERY, createSoundLoader, soundName } from './sounds.js';
import { audioContext, createEngine, playSample, renderSong, takeSpan } from './engine.js';
import { deleteBlob, loadBlob, loadState, saveBlob, saveState } from './store.js';

const $ = (id) => document.getElementById(id);

/** el('div.trida', { onclick }, ...potomci); texty se vkládají bezpečně jako text. */
function el(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = Object.assign(document.createElement(tag), props);
  if (classes.length) node.className = classes.join(' ');
  node.append(...children);
  return node;
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const decimal = (n, places = 1) => n.toLocaleString('cs-CZ', { maximumFractionDigits: places });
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
state.sounds ??= []; // vlastní zvuky [{ id, name }]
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

const sounds = createSoundLoader(
  (data) => audioContext().decodeAudioData(data),
  (id) => loadBlob(`sound-${id}`),
);
const currentBeat = () => song.pattern ?? KITS[GENRES[song.genre].beat];

const mixable = () => song.beat.type === 'drums' || song.beat.type === 'file';
const lyricBars = () => song.parts.reduce((n, p) => n + p.bars.length, 0);

function liveTakes() {
  return song.takes.filter((t) => buffers.has(t.id));
}

function songLength() {
  const takesEnd = Math.max(0, ...liveTakes().map((t) => t.start + buffers.get(t.id).duration - t.trimEnd));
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
      return Object.assign(viewCache.get(take), take, { buffer: buffers.get(take.id), dry: Boolean(take.sound) });
    }),
  };
}

const engine = createEngine(project, drawTransport);
const player = () => (mixable() ? engine : external);

async function refreshDrums() {
  const token = ++loadToken;
  const loop = await renderDrums(currentBeat(), song.bpm, 44100, sounds.get);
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
      const blob = await loadBlob(`beat-${song.id}`);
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

async function loadTakes() {
  const owner = song;
  for (const take of owner.takes) {
    if (buffers.has(take.id)) continue;
    try {
      if (take.sound) {
        buffers.set(take.id, await sounds.get(take.sound));
        continue;
      }
      const blob = await loadBlob(`take-${take.id}`);
      if (blob) buffers.set(take.id, await audioContext().decodeAudioData(await blob.arrayBuffer()));
    } catch {
      // Chybějící záběr ohlásí drawMix.
    }
  }
  if (owner === song) drawMix();
}

function changeBeat(beat) {
  if (song.beat.type === 'file' && beat.type !== 'file') deleteBlob(`beat-${song.id}`).catch(() => {});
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

$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  const owner = song;
  drawSource('Poslouchám beat a počítám tempo…');
  let buffer;
  try {
    buffer = await audioContext().decodeAudioData(await file.arrayBuffer());
  } catch {
    drawSource();
    return notice('Tenhle soubor prohlížeč neumí přehrát. Zkus MP3, M4A nebo WAV.');
  }
  try {
    await saveBlob(`beat-${owner.id}`, file);
  } catch {
    drawSource();
    return notice('Beat se nevešel do paměti prohlížeče. Uvolni místo nebo zkus menší soubor.');
  }
  if (owner !== song) return;
  const mono = buffer.getChannelData(0).slice();
  if (buffer.numberOfChannels > 1) {
    const right = buffer.getChannelData(1);
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) / 2;
  }
  const found = detectTempo(mono, buffer.sampleRate);
  await changeBeat({ type: 'file', name: file.name, detected: found?.bpm ?? null });
  if (found) {
    song.offset = found.offset;
    song.synced = true;
    setBpm(found.bpm);
  }
};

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
}

// --- Tempo, žánr, hustota ------------------------------------------------

let drumTimer;
function setBpm(value, manual = true) {
  if (!Number.isFinite(value)) return drawTempo();
  const next = Math.round(clampBpm(value) * 10) / 10;
  if (next !== song.bpm && song.takes.some((t) => !t.sound) && song.beat.type === 'drums')
    toast(`Hlas je nahraný v tempu ${decimal(song.bpm)} BPM, v novém tempu nebude sedět.`);
  song.bpm = next;
  if (manual) song.bpmSet = true;
  save();
  drawTempo();
  drawLyrics();
  drawMix();
  clearTimeout(drumTimer);
  if (song.beat.type === 'drums') drumTimer = setTimeout(async () => (await refreshDrums()) && engine.refresh(), 150);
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
function wave(buffer, color) {
  if (!waves.has(buffer)) {
    const canvas = el('canvas');
    peaks(canvas, buffer, color);
    waves.set(buffer, canvas);
  }
  // Jeden zvuk může být ve skladbě víckrát, každý pás potřebuje vlastní kopii.
  const source = waves.get(buffer);
  const copy = el('canvas', { width: source.width, height: source.height });
  copy.getContext('2d').drawImage(source, 0, 0);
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
      ? 'Klepnutím do pásu se posuneš na jiné místo skladby.'
      : 'Nasaď si sluchátka a dole klepni na Nahrát hlas. Po čtyřech ťuknutích se rozjede beat a nahráváš.'
    : 'Do skladby jde spojit jen beat ze souboru nebo vestavěný beat. Zvuk z YouTube a Spotify aplikace číst nesmí, takže k němu můžeš psát a zkoušet, ale ne nahrávat. Soubor s beatem přidáš v části Beat.';
  if (!mixable()) return;
  drawLanes();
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
      const canvas = place(wave(buffer, '#17121c'), take.start, take.start + buffer.duration, total);
      canvas.className = take.muted ? 'clip muted' : 'clip';
      canvas.style.clipPath = `inset(0 ${(take.trimEnd / buffer.duration) * 100}% 0 ${((span.from - take.start) / buffer.duration) * 100}%)`;
      return el('div.lane', {}, canvas);
    }),
  );
  $('timeline').querySelectorAll('.cut').forEach((n) => n.remove());
  $('timeline').append(place(el('div.cut'), 0, from, total), place(el('div.cut'), to, total, total));
  $('mix-from').max = $('mix-to').max = Math.ceil(total * 10) / 10;
  $('mix-from').value = from;
  $('mix-to').value = to;
  $('from-out').textContent = clockText(from);
  $('to-out').textContent = clockText(to);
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
      textContent: take.sound ? soundName(take.sound, state.sounds) : `Hlas ${song.takes.filter((t) => !t.sound).indexOf(take) + 1}`,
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
    slider('Uříznout začátek', take.trimStart, buffer.duration, trim('trimStart', 'trimEnd')),
    slider('Uříznout konec', take.trimEnd, buffer.duration, trim('trimEnd', 'trimStart')),
  );
}

function deleteTake(take) {
  const owner = song;
  const index = song.takes.indexOf(take);
  song.takes.splice(index, 1);
  takeChanged();
  toast(
    'Záběr smazán.',
    () => {
      owner.takes.splice(index, 0, take);
      takeChanged();
    },
    () => {
      buffers.delete(take.id);
      if (!take.sound) deleteBlob(`take-${take.id}`).catch(() => {});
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

$('timeline').onclick = (e) => {
  if (engine.recording()) return;
  const box = $('timeline').getBoundingClientRect();
  engine.seek(((e.clientX - box.left) / box.width) * songLength());
};

let resultUrl;
$('export').onclick = async () => {
  if (engine.recording() || !beatBuffer) return;
  engine.stop();
  const button = $('export');
  button.disabled = true;
  button.textContent = 'Skládám…';
  const name = `${song.title.trim().replace(/[\\/:*?"<>|]/g, '') || 'Skladba'}.wav`;
  try {
    const blob = await renderSong(project(), song.mix.from, songEnd(), song.mix.fade);
    URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(blob);
    const file = new File([blob], name, { type: 'audio/wav' });
    const actions = [el('a.button', { href: resultUrl, download: name, textContent: 'Stáhnout WAV' })];
    if (navigator.canShare?.({ files: [file] }))
      actions.unshift(el('button.main', { textContent: 'Uložit nebo sdílet', onclick: () => navigator.share({ files: [file] }).catch(() => {}) }));
    $('result').replaceChildren(
      el('p', { textContent: `Hotovo, ${clockText(songEnd() - song.mix.from)}.` }),
      el('audio', { controls: true, src: resultUrl }),
      el('div.row', {}, ...actions),
    );
    $('result').hidden = false;
  } catch {
    notice('Skladbu se nepodařilo vytvořit. Zkus ji zkrátit nebo zavřít jiné aplikace.');
  }
  button.disabled = false;
  button.textContent = 'Vytvořit skladbu';
};

// --- Zvuky a vlastní beat ----------------------------------------------------

const OWN = 'Moje';
let category = '808';
let picked = null; // zvolený zvuk z galerie
let page = 0; // zobrazený takt beatu
let openTrack = null; // řada s rozbaleným nastavením
let litStep = -1;
let stepButtons = []; // { node, step } pro rozsvěcení při hraní

async function hear(id, volume, pitch) {
  try {
    playSample(await sounds.get(id), volume, pitch);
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
    ...Object.values(KITS).map((kit) =>
      el('button', { textContent: kit.name, onclick: () => replaceBeat(copyBeat(kit), `Sada ${kit.name} nahradila tvůj beat.`) }),
    ),
  );
  const pages = [0, 1].slice(0, total / 16).map((n) =>
    el('button', {
      textContent: `Takt ${n + 1}`,
      ariaPressed: String(n === page),
      onclick: () => {
        page = n;
        drawBeat();
      },
    }),
  );
  pages.push(
    total === 16
      ? el('button', {
          textContent: 'Přidat druhý takt',
          onclick: () => {
            page = 1;
            editBeat((b) => b.tracks.forEach((t) => (t.steps = t.steps.repeat(2).slice(0, 32))));
          },
        })
      : el('button', {
          textContent: 'Jen jeden takt',
          onclick: () => {
            const { tracks } = copyBeat(beat);
            tracks.forEach((t) => (t.steps = t.steps.slice(0, 16)));
            replaceBeat({ tracks }, 'Druhý takt je pryč.');
          },
        }),
  );
  $('pages').replaceChildren(...pages);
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
        if (!player()?.playing() && track.steps[step % track.steps.length] !== 'x') hear(track.sound, track.volume, track.pitch);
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
          if (!open) hear(track.sound, track.volume, track.pitch);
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
        hear(track.sound, track.volume, pitch);
      },
    });
  return el(
    'div.settings',
    {},
    el('label.slider', {}, 'Hlasitost', volume),
    el('div.tone', {}, el('span', { textContent: `Výška tónu ${track.pitch > 0 ? '+' : ''}${track.pitch}` }), tone('−', -1), tone('+', 1)),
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

$('to-beat').onclick = () => {
  const sound = picked;
  editBeat((b) => {
    const total = beatSteps(b);
    b.tracks.push({ sound, steps: '.'.repeat(total), volume: 0.8, pitch: 0 });
  });
  $('tracks').lastElementChild.scrollIntoView({ block: 'center' });
  toast('Zvuk je v beatu. Klepni do políček, kdy má hrát.');
};

$('to-song').onclick = async () => {
  const owner = song;
  const sound = picked;
  const start = Math.max(0, engine.time());
  try {
    const buffer = await sounds.get(sound);
    const take = { id: uid(), sound, start, trimStart: 0, trimEnd: 0, volume: 0.8, muted: false };
    buffers.set(take.id, buffer);
    owner.takes.push(take);
  } catch (error) {
    return toast(error.message);
  }
  if (owner !== song) return save();
  takeChanged();
  toast(`Vloženo na ${clockText(start)}. Posuneš to v části Skladba.`);
};

$('clear-beat').onclick = () => {
  song.pattern ??= copyBeat(currentBeat());
  replaceBeat({ tracks: [] }, 'Beat je prázdný. Vyber zvuk a přidej ho.');
};

$('own-sound').onchange = async () => {
  const files = [...$('own-sound').files];
  $('own-sound').value = '';
  let failed = 0;
  for (const file of files) {
    try {
      const buffer = await audioContext().decodeAudioData(await file.arrayBuffer());
      const id = `own-${uid()}`;
      await saveBlob(`sound-${id}`, file);
      sounds.put(id, buffer);
      state.sounds.push({ id, name: file.name.replace(/\.[^.]+$/, '') });
      picked = id;
    } catch {
      failed++;
    }
  }
  if (!files.length) return;
  category = OWN;
  save();
  drawSounds();
  toast(failed ? `Nepodařilo se načíst: ${failed}. Zkus MP3, M4A nebo WAV.` : 'Přidáno mezi tvoje zvuky.');
};

$('delete-sound').onclick = () => {
  const id = picked;
  const used = state.songs.some((s) => s.pattern?.tracks.some((t) => t.sound === id) || s.takes.some((t) => t.sound === id));
  if (used) return toast('Tenhle zvuk používáš v některém textu, nejdřív ho odeber tam.');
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

function drawTransport() {
  const live = engine.recording();
  const playing = player()?.playing() ?? false;
  $('play').textContent = playing && !live ? 'Zastavit' : 'Pustit';
  $('play').disabled = live || (mixable() ? !beatBuffer : !external);
  $('rec').textContent = live ? 'Dokončit nahrávání' : 'Nahrát hlas';
  $('rec').classList.toggle('live', live);
  for (const id of ['songs', 'new-song', 'delete-song', 'use-drums', 'file', 'export', 'bpm', 'bpm-up', 'bpm-down', 'bpm-half', 'bpm-double', 'tap', 'to-song'])
    $(id).disabled = live;
  $('link-form').querySelector('button').disabled = live;
  $('text-start').hidden = live || !playing;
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

async function finishTake() {
  const owner = song;
  const result = engine.finishRecording();
  if (!result) return toast('Nic se nenahrálo.');
  const take = { id: uid(), start: result.start, trimStart: 0, trimEnd: 0, volume: 1, muted: false };
  buffers.set(take.id, await audioContext().decodeAudioData(await result.blob.arrayBuffer()));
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
  showTab('mix');
  toast(kept ? 'Nahráno. Poslechni si to tlačítkem Pustit.' : 'Nahráno, ale do paměti prohlížeče se to nevešlo. Vytvoř skladbu hned, jinak o hlas přijdeš.');
}

// Rozsvěcení dob a slabik podle polohy v beatu
let lit = { row: null, chip: null };
function drawPosition() {
  const source = player();
  const playing = source?.playing() ?? false;
  const t = source?.time() ?? 0;
  const position = (t - song.offset) / barSeconds(song.bpm);
  const inBar = position - Math.floor(position);
  const beat = Math.floor(inBar * 4);
  [...$('lights').children].forEach((light, i) => light.classList.toggle('on', playing && i === beat));
  $('clock').textContent = t < 0 ? `Za ${Math.ceil((-t * song.bpm) / 60)}` : clockText(t);
  $('playhead').style.left = `${Math.min(100, (Math.max(0, t) / (songLength() || 1)) * 100)}%`;

  const row = playing && t >= 0 ? (rows[Math.floor(position + 1e-6)] ?? null) : null;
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

  const step = playing && song.beat.type === 'drums' && t >= 0 ? Math.floor((t * song.bpm) / 15 + 1e-6) % beatSteps(currentBeat()) : -1;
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

function openSong(next) {
  song = next;
  focused = null;
  taps = [];
  $('tap').textContent = 'Ťukej do rytmu';
  staleResult();
  saveNow();
  drawAll();
  openBeat();
  loadTakes();
}

$('songs').onchange = () => openSong(state.songs.find((s) => s.id === $('songs').value));
$('new-song').onclick = () => {
  const next = newSong('');
  state.songs.unshift(next);
  openSong(next);
  showTab('text');
  $('title').focus();
};
$('delete-song').onclick = () => {
  const gone = song;
  const index = state.songs.indexOf(gone);
  state.songs.splice(index, 1);
  if (!state.songs.length) state.songs.push(newSong(''));
  openSong(state.songs[Math.min(index, state.songs.length - 1)]);
  toast(
    `Text „${gone.title.trim() || 'Bez názvu'}“ smazán.`,
    () => {
      state.songs.splice(index, 0, gone);
      openSong(gone);
    },
    () => {
      deleteBlob(`beat-${gone.id}`).catch(() => {});
      for (const take of gone.takes) {
        buffers.delete(take.id);
        deleteBlob(`take-${take.id}`).catch(() => {});
      }
    },
  );
};

function showTab(name) {
  document.body.dataset.tab = name;
  document.querySelectorAll('#tabs button').forEach((b) => (b.ariaPressed = String(b.dataset.tab === name)));
  if (name === 'text') rows.forEach((r) => fitHeight(r.area)); // skrytá pole nemají výšku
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

showTab('text');
drawAll();
openBeat();
loadTakes();

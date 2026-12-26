// Hlavní strana a seznamy: vokály, beaty, hotové skladby a texty.
import { $, askName, clockText, decimal, el, fileName, offerBlob, plural } from './ui.js';
import { GENRES } from './flow.js';
import { loadBlob } from './store.js';

const titleOf = (song) => song.title.trim() || 'Bez názvu';
const extension = (name) => name.match(/\.(\w{2,4})$/)?.[1] ?? 'mp3';

/**
 * `app` dává stránkám data a akce: { state, current(), isVoice, takeName, go, toast, save, openInStudio,
 * createSong, deleteSong, deleteTake, addVoice, addBeatFile, useFile, useBeat, renderBeatSong, remove }.
 */
export function createPages(app) {
  const { state } = app;
  const voices = () =>
    state.songs.flatMap((song) => song.takes.filter(app.isVoice).map((take) => ({ song, take, name: app.takeName(take, song) })));

  /** Řádek seznamu. Akce dostane prvek, kam může vložit přehrávač. */
  function item(name, meta, actions, open) {
    const result = el('div.result', { hidden: true });
    const head = [el('strong', { textContent: name }), el('span', { textContent: meta })];
    return el(
      'li',
      {},
      open ? el('button.head', { onclick: open }, ...head) : el('div.head', {}, ...head),
      el(
        'div.row',
        {},
        ...actions.map(([label, action]) => {
          const button = el('button', { textContent: label });
          button.onclick = async () => {
            button.disabled = true;
            try {
              await action(result);
            } catch (error) {
              app.toast(error.message || 'Nepovedlo se to, zkus to znovu.');
            }
            button.disabled = false;
          };
          return button;
        }),
      ),
      result,
    );
  }

  async function stored(key) {
    const blob = await loadBlob(key);
    if (!blob) throw new Error('Tahle nahrávka už v prohlížeči není.');
    return blob;
  }

  const rename = (thing, key = 'name') => async () => {
    const name = await askName(thing[key]);
    if (!name) return;
    thing[key] = name;
    app.save();
    draw();
  };

  const list = (items, empty) => (items.length ? el('ul.items', {}, ...items) : el('p', { textContent: empty }));

  function upload(label, multiple, action) {
    const input = el('input.hidden', { type: 'file', id: 'page-file', accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac', multiple });
    input.onchange = async () => {
      const files = [...input.files];
      input.value = '';
      for (const file of files) {
        try {
          await action(file);
        } catch (error) {
          app.toast(error.message);
        }
      }
      draw();
    };
      return [input, el('label.button.main', { htmlFor: 'page-file', textContent: label })];
  }

  const pages = {
    vokaly: () => ({
      title: 'Nahrané vokály',
      body: [
        ...upload('Přidat vokál ze souboru', true, app.addVoice),
        list(
          voices().map(({ song, take, name }) =>
            item(name, `${titleOf(song)}${take.seconds ? `, ${clockText(take.seconds)}` : ''}`, [
              ['Přehrát', async (host) => offerBlob(host, await stored(`take-${take.id}`), `${fileName(name, 'Vokál')}.wav`, { play: true })],
              ['Do studia', () => app.openInStudio(song, 'mix')],
              ['MP3', async (host) => offerBlob(host, await app.toMp3(await stored(`take-${take.id}`)), `${fileName(name, 'Vokál')}.mp3`)],
              ['Přejmenovat', async () => {
                take.name ??= name;
                await rename(take)();
              }],
              ['Smazat', () => app.deleteTake(take, song)],
            ]),
          ),
          'Zatím tu nic není. Hlas nahraješ ve studiu tlačítkem Nahrát hlas.',
        ),
      ],
    }),

    beaty: () => {
      const length = el(
        'select',
        { id: 'beat-length' },
        ...[4, 8, 16, 32, 64].map((n) => el('option', { value: n, textContent: plural(n, 'takt', 'takty', 'taktů'), selected: n === 16 })),
      );
      const bars = () => Number(length.value);
      return {
        title: 'Nahrané beaty',
        body: [
          ...upload('Nahrát beat ze souboru', true, app.addBeatFile),
          list(
            state.files.map((file) =>
              item(file.name, file.bpm ? `${decimal(file.bpm)} BPM` : 'Tempo neznámé', [
                ['Přehrát', async (host) => offerBlob(host, await stored(file.id), `${fileName(file.name.replace(/\.\w{2,4}$/, ''), 'Beat')}.${file.extension ?? extension(file.name)}`, { play: true })],
                ['Do studia', () => app.useFile(file)],
                ['Přejmenovat', rename(file)],
                ['Smazat', () => app.removeFile(file)],
              ]),
            ),
            'Beaty ze souborů se objeví tady.',
          ),
          el('h2', { textContent: 'Vytvořené ve studiu' }),
          ...(state.beats.length ? [el('label.length', {}, 'Délka MP3', length)] : []),
          list(
            state.beats.map((beat) =>
              item(beat.name, `${decimal(beat.bpm)} BPM`, [
                ['Přehrát', async (host) => offerBlob(host, app.toWav(await app.renderBeatSong(beat, 4)), `${fileName(beat.name, 'Beat')}.wav`, { play: true })],
                ['Do studia', () => app.useBeat(beat)],
                ['MP3', async (host) => {
                  const buffer = await app.renderBeatSong(beat, bars());
                  offerBlob(host, await app.toMp3(buffer), `${fileName(beat.name, 'Beat')}.mp3`);
                }],
                ['Přejmenovat', rename(beat)],
                ['Smazat', () => app.remove(state.beats, beat, `${beat.name} je smazaný.`)],
              ]),
            ),
            'Ve studiu si v části Zvuky slož beat a dej Uložit. Objeví se tady.',
          ),
        ],
      };
    },

    skladby: () => ({
      title: 'Hotové skladby',
      body: [
        list(
          state.tracks.map((track) => {
            const full = `${fileName(track.name, 'Skladba')}.${track.format}`;
            const date = new Date(track.created).toLocaleDateString('cs-CZ');
            return item(track.name, `${clockText(track.seconds)}, ${track.format.toUpperCase()}, ${date}`, [
              ['Přehrát', async (host) => offerBlob(host, await stored(`track-${track.id}`), full, { play: true })],
              ['Stáhnout', async (host) => offerBlob(host, await stored(`track-${track.id}`), full)],
              ['Přejmenovat', rename(track)],
              ['Smazat', () => app.remove(state.tracks, track, `${track.name} je smazaná.`, `track-${track.id}`)],
            ]);
          }),
          'Až ve studiu v části Skladba dáš Vytvořit MP3, uloží se hotová skladba sem.',
        ),
      ],
    }),

    texty: () => ({
      title: 'Seznam textů',
      body: [
        el('button.main', { textContent: 'Nový text', onclick: app.createSong }),
        list(
          state.songs.map((song) => {
            const lines = song.parts.flatMap((p) => p.bars).filter((b) => b.trim());
            const open = () => app.openInStudio(song, 'text');
            return item(
              titleOf(song),
              `${GENRES[song.genre].name}, ${decimal(song.bpm)} BPM, ${plural(lines.length, 'řádek', 'řádky', 'řádků')}`,
              [
                ['Otevřít', open],
                ['Živě', () => app.openInStudio(song, 'live')],
                ['Přejmenovat', rename(song, 'title')],
                ['Smazat', () => app.deleteSong(song)],
              ],
              open,
            );
          }),
          '',
        ),
      ],
    }),
  };

  function drawHome() {
    $('tile-studio').textContent = titleOf(app.current());
    $('tile-vokaly').textContent = plural(voices().length, 'vokál', 'vokály', 'vokálů');
    $('tile-beaty').textContent = plural(state.files.length + state.beats.length, 'beat', 'beaty', 'beatů');
    $('tile-skladby').textContent = plural(state.tracks.length, 'skladba', 'skladby', 'skladeb');
    $('tile-texty').textContent = plural(state.songs.length, 'text', 'texty', 'textů');
  }

  let shown = 'domu';
  function draw() {
    if (shown === 'domu') return drawHome();
    if (!pages[shown]) return;
    const { title, body } = pages[shown]();
    $('page-title').textContent = title;
    $('page-body').replaceChildren(...body);
  }
  return {
    has: (view) => view in pages,
    show(view) {
      shown = view;
      document.querySelectorAll('audio').forEach((a) => a.pause());
      $('page-body').replaceChildren();
      draw();
    },
    /** Překreslí seznam po změně dat. */
    refresh: draw,
  };
}

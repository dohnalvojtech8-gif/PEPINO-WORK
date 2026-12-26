// Společné drobnosti pro obrazovky.

export const $ = (id) => document.getElementById(id);

/** el('div.trida', { onclick }, ...potomci); texty se vkládají bezpečně jako text. */
export function el(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = Object.assign(document.createElement(tag), props);
  if (classes.length) node.className = classes.join(' ');
  node.append(...children);
  return node;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const decimal = (n, places = 1) => n.toLocaleString('cs-CZ', { maximumFractionDigits: places });

/** plural(3, 'text', 'texty', 'textů') → „3 texty“ */
export const plural = (n, one, few, many) => `${n} ${n === 1 ? one : n > 1 && n < 5 ? few : many}`;

export const fileName = (text, fallback) => text.trim().replace(/[\\/:*?"<>|]/g, '') || fallback;

/**
 * Tažení prstem po prvku. `onMove(0–1)` běží během tažení, `onDrop(0–1)` po puštění.
 * Řešíme to sami, protože iPhone u posuvníku nereaguje na klepnutí mimo jezdce.
 */
export function onScrub(node, { enabled = () => true, onMove, onDrop }) {
  let share = null;
  const read = (e) => {
    const box = node.getBoundingClientRect();
    share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    onMove(share);
  };
  node.addEventListener('pointerdown', (e) => {
    if (!enabled() || e.button) return;
    node.setPointerCapture(e.pointerId);
    read(e);
  });
  node.addEventListener('pointermove', (e) => share !== null && read(e));
  node.addEventListener('pointerup', () => {
    if (share === null) return;
    const at = share;
    share = null;
    onDrop(at);
  });
  node.addEventListener('pointercancel', () => {
    share = null;
    onDrop(null); // prst začal posouvat stránku
  });
}

/** Posuvník polohy v sekundách: { node, show(čas, délka) }. */
export function seekBar(label, onSeek) {
  const input = el('input.seek', { type: 'range', min: 0, max: 1, step: 0.01, value: 0, ariaLabel: label });
  let dragging = false;
  let total = 0;
  const paint = (time) => {
    input.value = time;
    input.style.setProperty('--at', `${total ? (time / total) * 100 : 0}%`);
    input.ariaValueText = `${clockText(time)} z ${clockText(total)}`;
  };
  const now = el('span', { textContent: '0:00' });
  const end = el('span', { textContent: '0:00' });
  onScrub(input, {
    enabled: () => !input.disabled && total > 0,
    onMove: (share) => {
      dragging = true;
      paint(share * total);
      now.textContent = clockText(share * total);
    },
    onDrop: (share) => {
      dragging = false;
      if (share !== null) onSeek(share * total);
    },
  });
  // Myš a prst obslouží onScrub, vlastní tažení prohlížeče by se s ním tlouklo.
  input.addEventListener('pointerdown', (e) => e.preventDefault());
  input.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  input.onkeydown = (e) => {
    const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, Home: -Infinity, End: Infinity }[e.key];
    if (!step || !total) return;
    e.preventDefault();
    onSeek(Math.min(total, Math.max(0, Number(input.value) + step)));
  };
  return {
    node: el('div.seekbar', {}, now, input, end),
    input,
    show(time, length, text = clockText(time)) {
      if (dragging) return;
      total = length;
      input.max = length || 1;
      paint(Math.min(length, Math.max(0, time)));
      now.textContent = text;
      end.textContent = clockText(length);
    },
  };
}

/** Přehrávač nahrávky s posuvníkem. */
function playerFor(url) {
  const audio = el('audio', { src: url, preload: 'metadata' });
  const button = el('button', { textContent: 'Přehrát', onclick: () => (audio.paused ? audio.play().catch(() => {}) : audio.pause()) });
  const length = () => (Number.isFinite(audio.duration) ? audio.duration : 0);
  const draw = () => bar.show(audio.currentTime, length());
  const bar = seekBar('Poloha v nahrávce', (time) => {
    audio.currentTime = time;
    draw();
  });
  const follow = () => {
    draw();
    if (!audio.paused && audio.isConnected) requestAnimationFrame(follow);
  };
  audio.onloadedmetadata = audio.ondurationchange = audio.onseeked = draw;
  audio.onplay = () => {
    document.querySelectorAll('audio').forEach((a) => a !== audio && a.pause());
    button.textContent = 'Zastavit';
    follow();
  };
  audio.onpause = () => {
    button.textContent = 'Přehrát';
    draw();
  };
  return { audio, node: el('div.player', {}, audio, button, bar.node) };
}

const urls = new WeakMap();
/** Ukáže v `host` přehrávač a tlačítka na uložení. `full` je název i s příponou. */
export function offerBlob(host, blob, full, { play = false, note = full } = {}) {
  URL.revokeObjectURL(urls.get(host));
  const url = URL.createObjectURL(blob);
  urls.set(host, url);
  const file = new File([blob], full, { type: blob.type });
  const actions = [el('a.button', { href: url, download: full, textContent: 'Stáhnout' })];
  // Na iPhonu vede cesta do Souborů přes sdílení.
  if (navigator.canShare?.({ files: [file] }))
    actions.unshift(el('button.main', { textContent: 'Uložit nebo sdílet', onclick: () => navigator.share({ files: [file] }).catch(() => {}) }));
  host.querySelector('audio')?.pause();
  const { audio, node } = playerFor(url);
  host.replaceChildren(el('p', { textContent: note }), node, el('div.row', {}, ...actions));
  host.hidden = false;
  host.scrollIntoView({ block: 'nearest' });
  if (play) audio.play().catch(() => {}); // když prohlížeč nedovolí, zbude tlačítko
}

/** Zeptá se na nový název; při zrušení vrátí null. */
export function askName(current) {
  const dialog = $('rename');
  $('new-name').value = current;
  dialog.returnValue = '';
  dialog.showModal();
  $('new-name').select();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve((dialog.returnValue === 'save' && $('new-name').value.trim()) || null);
  });
}

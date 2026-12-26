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
  const audio = el('audio', { controls: true, src: url });
  audio.onplay = () => document.querySelectorAll('audio').forEach((a) => a !== audio && a.pause());
  host.replaceChildren(el('p', { textContent: note }), audio, el('div.row', {}, ...actions));
  host.hidden = false;
  host.scrollIntoView({ block: 'nearest' });
  if (play) audio.play().catch(() => {}); // když prohlížeč nedovolí, zbude tlačítko přehrávače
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

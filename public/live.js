// Živý text: řádky jedou s beatem a slabiky se vybarvují ve chvíli, kdy zazní.
import { el } from './ui.js';
import { syllabify } from './syllables.js';
import { beatCounts } from './flow.js';

/** Slabiky řádku s časem v rámci taktu (0 až 1) a kusem původního textu. */
export function timeSyllables(line, custom, goal) {
  const text = line.normalize('NFC');
  const syllables = syllabify(text, custom);
  const slots = beatCounts(Math.max(syllables.length, goal)).flatMap((count, beat) =>
    Array.from({ length: count }, (_, i) => ({ beat, from: (beat + i / count) / 4, to: (beat + (i + 1) / count) / 4 })),
  );
  return syllables.map((s, i) => ({
    ...slots[i],
    // Mezery a interpunkce patří k předchozí slabice.
    text: text.slice(i ? s.start : 0, syllables[i + 1]?.start ?? text.length),
  }));
}

export function createLive(host, onPick) {
  let lines = []; // { node, index, parts: [{ node, from, to }] }
  let current = null;

  /** `bars` jsou všechny takty textu po řadě; prázdné tvoří pauzu. */
  function build(bars, custom, goal) {
    lines = [];
    current = null;
    bars.forEach((bar, index) => {
      if (!bar.trim()) return;
      const parts = timeSyllables(bar, custom, goal).map((s) => ({ ...s, node: el(`span.b${s.beat}`, { textContent: s.text }) }));
      const node = el('button', { onclick: () => onPick(index) }, ...(parts.length ? parts.map((p) => p.node) : [bar]));
      lines.push({ node, index, parts });
    });
    host.replaceChildren(
      ...(lines.length ? lines.map((l) => l.node) : [el('p', { textContent: 'Text je zatím prázdný. Napiš pár řádků a vrať se sem.' })]),
    );
  }

  /** `position` je poloha v taktech od začátku textu. Vrací počet dob do dalšího řádku, když je pauza. */
  function show(position) {
    const bar = Math.floor(position + 1e-6);
    const playing = lines.find((l) => l.index === bar) ?? null;
    const next = lines.find((l) => l.index > position) ?? null;
    const focus = playing ?? next ?? lines.at(-1) ?? null;
    for (const line of lines) {
      const done = line.index < bar;
      line.node.classList.toggle('done', done);
      line.node.classList.toggle('now', line === playing);
      for (const part of line.parts) {
        const share = done ? 1 : line === playing ? Math.min(1, Math.max(0, (position - bar - part.from) / (part.to - part.from))) : 0;
        if (part.share !== share) {
          part.share = share;
          part.node.style.setProperty('--fill', `${share * 100}%`);
        }
      }
    }
    if (focus !== current) {
      current = focus;
      if (focus) {
        const top = focus.node.offsetTop - host.offsetTop - (host.clientHeight - focus.node.offsetHeight) / 2;
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        host.scrollTo({ top, behavior: calm ? 'auto' : 'smooth' });
      }
    }
    return !playing && next ? Math.ceil((next.index - position) * 4) : 0;
  }

  return { build, show, first: () => lines[0]?.index ?? 0 };
}

let lock = null;
/** Drží displej rozsvícený, dokud se zpívá. */
export async function keepAwake(on) {
  try {
    if (on && !lock) {
      lock = 'čeká';
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => (lock = null));
    } else if (!on && lock?.release) await lock.release();
  } catch {
    lock = null; // starší prohlížeč to neumí
  }
}

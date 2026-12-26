// Přizpůsobení smyček tempu: změna délky beze změny výšky tónu (metoda WSOLA).
import { detectTempo } from './tempo.js';

const FRAME = 2048;
const HOP = FRAME / 2;
const SEARCH = 512;

const hann = Float32Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));

/** Natáhne nebo zkrátí kanály přesně na `length` vzorků. */
export function stretch(channels, length) {
  const input = channels[0].length;
  if (Math.abs(length - input) <= input * 0.0005) return channels.map((c) => fitLength(c, length));
  const speed = input / length;
  const guide = channels.length === 1 ? channels[0] : channels[0].map((v, i) => v + channels[1][i]);
  const out = channels.map(() => new Float32Array(length));
  let previous = -HOP; // vstupní pozice minulého okna
  for (let at = -HOP; at < length; at += HOP) {
    const wanted = Math.round((at + HOP) * speed) - HOP;
    let from = wanted;
    if (at > -HOP) {
      // Nejlépe navazuje místo, které se podobá přirozenému pokračování minulého okna.
      const natural = previous + HOP;
      let best = -Infinity;
      for (let d = -SEARCH; d <= SEARCH; d += 4) {
        let match = 0;
        for (let i = 0; i < HOP; i += 8) match += (guide[wanted + d + i] || 0) * (guide[natural + i] || 0);
        match -= Math.abs(d) * 1e-6; // při shodě zůstat co nejblíž
        if (match > best) {
          best = match;
          from = wanted + d;
        }
      }
    }
    channels.forEach((c, n) => {
      const start = Math.max(0, -at);
      const end = Math.min(FRAME, length - at);
      for (let i = start; i < end; i++) out[n][at + i] += (c[from + i] || 0) * hann[i];
    });
    previous = from;
  }
  return out;
}

function fitLength(samples, length) {
  const out = new Float32Array(length);
  out.set(samples.subarray(0, length));
  return out;
}

/** Vzorek, na kterém zvuk opravdu začíná. */
export function soundStart(channel, limit) {
  let peak = 0;
  for (const v of channel) peak = Math.max(peak, Math.abs(v));
  const end = Math.min(channel.length, limit);
  for (let i = 0; i < end; i++) if (Math.abs(channel[i]) > peak * 0.01) return Math.max(0, i - 32);
  return 0;
}

/** Zvuky delší než tohle bereme jako smyčky. */
export const LOOP_SECONDS = 1.6;

/**
 * Jak smyčku přizpůsobit tempu: { from, bars, seconds }.
 * `from` je první doba, `seconds` délka použité části, `bars` kolik taktů má vyplnit.
 */
export function planFit(mono, sampleRate, bpm) {
  const duration = mono.length / sampleRate;
  const near = (length) => 2 ** Math.round(Math.log2(length / (240 / bpm)));
  const lead = soundStart(mono, sampleRate * 0.1) / sampleRate;
  const found = duration >= 8 ? detectTempo(mono, sampleRate) : null;
  if (found) {
    // Tempo o oktávu jinde (70 a 140) je totéž, vybereme bližší.
    let own = found.bpm;
    while (own / bpm > Math.SQRT2) own /= 2;
    while (own / bpm < Math.SQRT1_2) own *= 2;
    const bar = 240 / own;
    const from = found.offset % bar < 0.06 ? 0 : found.offset % bar;
    const bars = Math.max(1, Math.floor((duration - from) / bar + 0.1));
    return { from, bars, seconds: Math.min(bars * bar, duration - from) };
  }
  const seconds = duration - lead;
  return { from: lead, bars: Math.max(0.25, near(seconds)), seconds };
}

// Která role zvuku patří do rytmu a kam: podle ní aplikace srovná přidané zvuky.
import { GALLERY } from './sounds.js';
import { KITS } from './drums.js';

const EXCEPTIONS = {
  '808_kick': 'kick', '808_kick_long': 'kick', '808_bass': 'bass', '808_bass_low': 'bass', '808_bass_drive': 'bass',
  '808_snare': 'snare', '808_clap': 'snare', '808_rim': 'rim', '808_hat': 'hat', '808_hat_open': 'open', '808_crash': 'crash',
  '808_shaker': 'shaker', drum_cymbal_open: 'open', drum_cymbal_soft: 'crash', drum_cymbal_hard: 'crash',
  drum_splash_soft: 'crash', drum_splash_hard: 'crash',
};
const BY_CATEGORY = {
  Kopáky: 'kick', 'Snare a clap': 'snare', Činely: 'hat', Perkuse: 'percussion', '808': 'percussion',
  Basy: 'bass', Melodie: 'melody', Efekty: 'effect',
};
const roles = new Map(
  Object.entries(GALLERY).flatMap(([category, list]) => list.map((s) => [s.id, EXCEPTIONS[s.id] ?? BY_CATEGORY[category]])),
);

const VOLUME = {
  kick: 1, bass: 0.9, snare: 0.75, hat: 0.35, open: 0.3, crash: 0.35, rim: 0.4, shaker: 0.35,
  percussion: 0.45, melody: 0.5, effect: 0.4, loop: 0.7,
};

// Dva takty pro role, které v sadě žánru nejsou.
const GENERAL = {
  kick: 'x.......x.......x.......x.......',
  snare: '....x.......x.......x.......x...',
  hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.',
  open: '..............x...............x.',
  crash: 'x...............................',
  rim: '...x......x........x......x.....',
  shaker: '..x...x...x...x...x...x...x...x.',
  percussion: '......x...x...........x..x......',
  melody: 'x...............x...............',
  effect: '............................x...',
  loop: 'x',
};

/** Odhad role vlastního zvuku z toho, jak je dlouhý a jak vysoko zní. */
export function guessRole(samples, sampleRate, loopSeconds) {
  if (samples.length / sampleRate >= loopSeconds) return 'loop';
  let energy = 0;
  let change = 0;
  for (let i = 1; i < samples.length; i++) {
    energy += samples[i] ** 2;
    change += (samples[i] - samples[i - 1]) ** 2;
  }
  if (!energy) return 'percussion';
  // Průměrná frekvence vážená energií.
  const frequency = (Math.sqrt(change / energy) * sampleRate) / (2 * Math.PI);
  if (frequency < 400) return samples.length / sampleRate > 0.8 ? 'bass' : 'kick';
  return frequency > 6000 ? 'hat' : 'snare';
}

export const roleOf = (sound, own = []) => roles.get(sound) ?? own.find((s) => s.id === sound)?.role ?? 'percussion';

/** Kroky pro roli v dané sadě, dlouhé `total`. */
export function suggestSteps(role, kitKey, total) {
  const kit = KITS[kitKey].tracks;
  const of = (wanted) => kit.find((t) => roleOf(t.sound) === wanted)?.steps;
  if (role === 'loop') return 'x'.padEnd(total, '.');
  const steps = of(role) ?? (role === 'bass' ? of('kick') : null) ?? GENERAL[role];
  return steps.repeat(Math.ceil(total / steps.length)).slice(0, total);
}

/** Srovná řady beatu: kroky i hlasitost podle role; výšku tónu nechá. */
export function arrange(beat, kitKey, own) {
  const total = Math.max(16, ...beat.tracks.map((t) => t.steps.length));
  return {
    tracks: beat.tracks.map((track) => {
      const role = roleOf(track.sound, own);
      return { ...track, steps: suggestSteps(role, kitKey, total), volume: VOLUME[role], fit: role === 'loop' };
    }),
  };
}

export const suggestedVolume = (role) => VOLUME[role];

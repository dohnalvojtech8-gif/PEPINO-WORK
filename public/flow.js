// Žánry a rozložení slabik do taktu (4/4).

// rate = slabik za sekundu při střední hustotě
export const GENRES = {
  rap: { name: 'Rap', bpm: 90, rate: 4.5, verse: 16, chorus: 8, beat: 'boombap' },
  trap: { name: 'Trap', bpm: 140, rate: 5, verse: 16, chorus: 8, beat: 'trap' },
  drill: { name: 'Drill', bpm: 142, rate: 5.6, verse: 16, chorus: 8, beat: 'trap' },
  rnb: { name: 'R&B', bpm: 78, rate: 3.3, verse: 8, chorus: 8, beat: 'boombap' },
  pop: { name: 'Pop', bpm: 110, rate: 3.4, verse: 8, chorus: 8, beat: 'four' },
  rock: { name: 'Rock', bpm: 120, rate: 3.2, verse: 8, chorus: 8, beat: 'rock' },
};

export const DENSITY = {
  low: { name: 'Volně', factor: 0.75 },
  mid: { name: 'Středně', factor: 1 },
  high: { name: 'Hustě', factor: 1.35 },
};

export const MIN_BPM = 50;
export const MAX_BPM = 200;
export const clampBpm = (bpm) => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));

export const barSeconds = (bpm) => 240 / bpm;

/** Doporučený počet slabik na jeden takt. */
export function targetSyllables(bpm, genre, density) {
  const n = Math.round(barSeconds(bpm) * GENRES[genre].rate * DENSITY[density].factor);
  return Math.min(24, Math.max(4, n));
}

/** Kolik slabik připadne na každou ze čtyř dob; zbytek dostanou nejdřív těžké doby 1 a 3. */
export function beatCounts(syllables) {
  const counts = Array(4).fill(Math.floor(syllables / 4));
  [0, 2, 1, 3].slice(0, syllables % 4).forEach((beat) => counts[beat]++);
  return counts;
}

/** Hodnocení řádku vůči cíli s tolerancí jedné slabiky. */
export function rateLine(count, target) {
  if (!count) return 'empty';
  if (count < target - 1) return 'short';
  return count > target + 1 ? 'long' : 'fit';
}

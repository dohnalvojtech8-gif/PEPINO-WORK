// Zjištění tempa ze zvuku a z ťukání.

const HOP_SECONDS = 0.01;
const MAX_SECONDS = 120;

/** Nástupy zvuku v krocích po 10 ms; `low` sleduje jen basy (kopák). */
function onsets(samples, sampleRate) {
  const hop = Math.round(sampleRate * HOP_SECONDS);
  const frames = Math.floor(samples.length / hop);
  const full = new Float32Array(frames);
  const low = new Float32Array(frames);
  const k = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
  let lp = 0;
  let prevFull = 0;
  let prevLow = 0;
  for (let f = 0; f < frames; f++) {
    let eFull = 0;
    let eLow = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      const x = samples[i];
      lp += k * (x - lp);
      eFull += x * x;
      eLow += lp * lp;
    }
    const lFull = Math.log(1 + (1000 * eFull) / hop);
    const lLow = Math.log(1 + (1000 * eLow) / hop);
    if (f) {
      full[f] = Math.max(0, lFull - prevFull);
      low[f] = Math.max(0, lLow - prevLow);
    }
    prevFull = lFull;
    prevLow = lLow;
  }
  return { env: full.map((v, i) => v + low[i]), low, hopSeconds: hop / sampleRate };
}

const at = (a, i) => Math.max(a[i - 1] || 0, a[i] || 0, a[i + 1] || 0);

function autocorrelation(env, lag) {
  const base = Math.floor(lag);
  const frac = lag - base;
  let sum = 0;
  const n = env.length - base - 1;
  if (n <= 0) return 0;
  for (let i = 0; i < n; i++) sum += env[i] * (env[i + base] * (1 - frac) + env[i + base + 1] * frac);
  return sum / n;
}

/** Nejlepší posun mřížky dob pro danou periodu. */
function bestPhase(env, period) {
  let best = { score: -1, phase: 0 };
  for (let phase = 0; phase < period; phase++) {
    let sum = 0;
    let n = 0;
    for (let t = phase; t < env.length; t += period, n++) sum += env[Math.round(t)] || 0;
    if (sum / n > best.score) best = { score: sum / n, phase };
  }
  return best;
}

/** Vrátí { bpm, offset } (offset = čas první doby v sekundách) nebo null, když rytmus není slyšet. */
export function detectTempo(samples, sampleRate) {
  const { env, low, hopSeconds } = onsets(samples.subarray(0, MAX_SECONDS * sampleRate), sampleRate);
  const mean = env.reduce((a, b) => a + b, 0) / (env.length || 1);
  if (env.length * hopSeconds < 5 || mean < 1e-4) return null;
  const centered = env.map((v) => v - mean);

  let coarse = { score: -Infinity, bpm: 0 };
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const lag = 60 / bpm / hopSeconds;
    // Celý takt má největší váhu, jinak synkopy svádějí k tempu 4/3.
    const periodicity =
      0.5 * autocorrelation(centered, lag) + 0.5 * autocorrelation(centered, 2 * lag) + 2 * autocorrelation(centered, 4 * lag);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.7) ** 2);
    const score = periodicity * prior;
    if (score > coarse.score) coarse = { score, bpm };
  }
  if (coarse.score <= 0) return null;

  let fine = { score: -1, bpm: coarse.bpm, phase: 0 };
  for (let bpm = coarse.bpm - 1.5; bpm <= coarse.bpm + 1.5; bpm += 0.05) {
    const hit = bestPhase(env, 60 / bpm / hopSeconds);
    if (hit.score > fine.score) fine = { ...hit, bpm };
  }

  const whole = Math.round(fine.bpm);
  const bpm = Math.abs(fine.bpm - whole) <= 0.15 ? whole : Math.round(fine.bpm * 10) / 10;

  // První doba taktu bývá ta s nejsilnějším basem.
  const period = 60 / bpm / hopSeconds;
  const { phase } = bestPhase(env, period);
  const strength = [0, 0, 0, 0];
  for (let i = 0, t = phase; t < low.length; i++, t += period) strength[i % 4] += at(low, Math.round(t));
  const downbeat = strength.indexOf(Math.max(...strength));
  return { bpm, offset: (phase + downbeat * period) * hopSeconds };
}

/** Tempo z časů ťuknutí v sekundách; potřebuje aspoň čtyři. */
export function tapTempo(times) {
  const n = times.length;
  if (n < 4) return null;
  const mi = (n - 1) / 2;
  const mt = times.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  times.forEach((t, i) => {
    num += (i - mi) * (t - mt);
    den += (i - mi) ** 2;
  });
  return Math.round(60 / (num / den));
}

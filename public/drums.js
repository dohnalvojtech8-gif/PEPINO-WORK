// Vestavěné beaty: jeden takt v šestnáctinách, x = úder.
const PATTERNS = {
  boombap: { kick: 'x......x..x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.' },
  trap: { kick: 'x.....x....x....', snare: '........x.......', hat: 'x.x.x.xxx.x.xxx.' },
  four: { kick: 'x...x...x...x...', snare: '....x.......x...', hat: '..x...x...x...x.' },
  rock: { kick: 'x.......x.x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.' },
};

const SOUNDS = {
  kick: { volume: 0.8, length: 0.3 },
  snare: { volume: 0.45, length: 0.18, highpass: 1500 },
  hat: { volume: 0.16, length: 0.05, highpass: 8000 },
};

function hit(ctx, noise, kind, when) {
  const { volume, length, highpass } = SOUNDS[kind];
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  gain.gain.setValueAtTime(volume, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + length);
  let source;
  if (highpass) {
    source = ctx.createBufferSource();
    source.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = highpass;
    source.connect(filter).connect(gain);
  } else {
    source = ctx.createOscillator();
    source.frequency.setValueAtTime(140, when);
    source.frequency.exponentialRampToValueAtTime(45, when + 0.12);
    source.connect(gain);
  }
  source.start(when);
  source.stop(when + length);
}

/** Vykreslí jeden takt do smyčky, která na sebe plynule navazuje. */
export async function renderDrums(style, bpm, sampleRate) {
  const barFrames = Math.round((240 / bpm) * sampleRate);
  const ctx = new OfflineAudioContext(1, barFrames * 2, sampleRate);
  const noise = ctx.createBuffer(1, Math.round(sampleRate / 4), sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  for (let step = 0; step < 32; step++) {
    for (const kind of Object.keys(SOUNDS)) {
      if (PATTERNS[style][kind][step % 16] === 'x') hit(ctx, noise, kind, (step * 15) / bpm);
    }
  }
  const twoBars = await ctx.startRendering();
  // Druhý takt už obsahuje dozvuk konce prvního.
  const loop = new AudioBuffer({ length: barFrames, sampleRate, numberOfChannels: 1 });
  loop.copyToChannel(twoBars.getChannelData(0).subarray(barFrames), 0);
  return loop;
}

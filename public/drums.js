// Vestavěné a vlastní beaty: řady zvuků v šestnáctinách, x = úder.
//
// Beat: { tracks: [{ sound, steps, volume, pitch, fit }] }, steps má 16, 32 nebo 64 znaků (1, 2 nebo 4 takty).
// fit = smyčka se přizpůsobí tempu.

const kit = (name, ...rows) => ({
  name,
  tracks: rows.map(([sound, steps, volume = 0.8, pitch = 0]) => ({ sound, steps, volume, pitch })),
});

export const KITS = {
  boombap: kit('Boom bap',
    ['bd_fat', 'x......x..x.....x......x.xx.....', 1],
    ['sn_dolf', '....x.......x.......x.......x...', 0.8],
    ['drum_cymbal_closed', 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', 0.35]),
  trap: kit('Trap 808',
    ['808_bass', 'x.....x...x.....x.....x....x....', 0.9],
    ['808_kick', 'x.....x...x.....x.....x....x....', 0.6],
    ['808_clap', '........x...............x.......', 0.7],
    ['808_hat', 'x.x.x.x.x.x.xxx.x.x.xxx.x.x.x.xx', 0.35]),
  drill: kit('Drill',
    ['808_bass_low', 'x..x......x.....x..x..x.......x.', 0.9],
    ['bd_pure', 'x..x......x.....x..x..x.......x.', 0.6],
    ['808_snare', '......x.......x.......x......x..', 0.65],
    ['808_hat', 'x..x..x.x..x..x.x..x..x.x..x.xx.', 0.35],
    ['808_rim', '..........x...............x.....', 0.4]),
  rnb: kit('R&B',
    ['808_kick_long', 'x.........x.....x......x..x.....', 0.8],
    ['perc_snap', '....x.......x.......x.......x...', 0.7],
    ['808_hat', 'x.x.x.x.x.x.x.x.x.x.x.x.x.xxx.x.', 0.28],
    ['808_shaker', '..x...x...x...x...x...x...x...x.', 0.35]),
  four: kit('House a pop',
    ['bd_haus', 'x...x...x...x...', 1],
    ['808_clap', '....x.......x...', 0.6],
    ['808_hat_open', '..x...x...x...x.', 0.3]),
  rock: kit('Živé bicí',
    ['drum_bass_hard', 'x.......x.x.....', 1],
    ['drum_snare_hard', '....x.......x...', 0.8],
    ['drum_cymbal_closed', 'x.x.x.x.x.x.x.x.', 0.4]),
};

export const copyBeat = (beat) => ({ tracks: beat.tracks.map((t) => ({ ...t })) });
export const beatSteps = (beat) => Math.max(16, ...beat.tracks.map((t) => t.steps.length));

/** Úryvky k přehrání: každý úder řady utne ten předchozí, jako na bicím automatu. */
export function trackHits(steps, total) {
  const hits = [];
  for (let i = 0; i < total; i++) if (steps[i % steps.length] === 'x') hits.push(i);
  return hits;
}

/** Vykreslí beat do smyčky, která na sebe plynule navazuje. `getSound(track)` vrací Promise<AudioBuffer>. */
export async function renderDrums(beat, bpm, sampleRate, getSound) {
  const stepSeconds = 15 / bpm;
  const steps = beatSteps(beat);
  const loopFrames = Math.round(steps * stepSeconds * sampleRate);
  const loopSeconds = loopFrames / sampleRate;
  // Chybějící zvuk umlčí jen svou řadu.
  const sounds = await Promise.all(beat.tracks.map((t) => getSound(t).catch(() => null)));
  const longest = Math.max(0, ...sounds.map((s, i) => (s ? s.duration / 2 ** (beat.tracks[i].pitch / 12) : 0)));
  const copies = 1 + Math.ceil(longest / loopSeconds);
  const ctx = new OfflineAudioContext(1, loopFrames * copies, sampleRate);
  beat.tracks.forEach((track, i) => {
    if (!sounds[i]) return;
    const hits = [];
    for (let c = 0; c < copies; c++) for (const s of trackHits(track.steps, steps)) hits.push(c * loopSeconds + s * stepSeconds);
    hits.forEach((when, n) => {
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = sounds[i];
      source.playbackRate.value = 2 ** (track.pitch / 12);
      gain.gain.value = track.volume;
      source.connect(gain).connect(ctx.destination);
      source.start(when);
      const next = hits[n + 1];
      if (next !== undefined) {
        gain.gain.setValueAtTime(track.volume, Math.max(when, next - 0.004));
        gain.gain.linearRampToValueAtTime(0, next);
        source.stop(next);
      }
    });
  });
  const rendered = await ctx.startRendering();
  // Poslední kopie už obsahuje dozvuky z předchozích.
  const loop = new AudioBuffer({ length: loopFrames, sampleRate, numberOfChannels: 1 });
  loop.copyToChannel(rendered.getChannelData(0).subarray(loopFrames * (copies - 1)), 0);
  return loop;
}

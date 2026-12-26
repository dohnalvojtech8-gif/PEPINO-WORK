// Přehrávání beatu spolu s hlasem, nahrávání a vykreslení hotové skladby.
//
// Projekt: { beat: AudioBuffer|null, loop, bpm, end, repeat,
//            takes: [{ buffer, start, trimStart, trimEnd, repeat, volume, muted, dry }],
//            (dry = bez úprav hlasu, repeat = kolikrát za sebou)
//            mix: { beat, voice, room } }
import { encodeWav } from './wav.js';

let context;
export function audioContext() {
  if (!context) {
    context = new (window.AudioContext || window.webkitAudioContext)();
    sessionType('playback');
  }
  return context;
}

// Na iPhonu by jinak zvuk umlčel přepínač tichého režimu.
function sessionType(type) {
  if (navigator.audioSession) navigator.audioSession.type = type;
}

/** Délka jednoho zopakování po ořezu. */
export const passLength = (take) => take.buffer.duration - take.trimStart - take.trimEnd;
export function takeSpan(take) {
  const from = take.start + take.trimStart;
  return { from, to: from + passLength(take) * (take.repeat ?? 1) };
}

function roomImpulse(ctx) {
  const length = Math.round(ctx.sampleRate * 1.4);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = impulse.getChannelData(c);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  }
  return impulse;
}

function startBeat(ctx, beat, loop, to, when, from) {
  if (!beat || (!loop && from >= beat.duration)) return null;
  const source = ctx.createBufferSource();
  source.buffer = beat;
  source.loop = loop;
  source.connect(to);
  source.start(when, loop ? from % beat.duration : from);
  return source;
}

/** Zapojí celý projekt; stejně pro poslech i pro uložení. */
function connect(ctx, project, when, from) {
  const gain = (value, to) => {
    const node = ctx.createGain();
    node.gain.value = value;
    node.connect(to);
    return node;
  };
  const out = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  out.connect(limiter).connect(ctx.destination);

  const beatGain = gain(project.mix.beat, out);
  const voiceGain = gain(project.mix.voice, out);
  const room = ctx.createConvolver();
  room.buffer = roomImpulse(ctx);
  room.connect(voiceGain);
  const roomGain = gain(project.mix.room, room);
  const voiceIn = ctx.createBiquadFilter();
  voiceIn.type = 'highpass';
  voiceIn.frequency.value = 90;
  const leveler = ctx.createDynamicsCompressor();
  leveler.threshold.value = -22;
  leveler.ratio.value = 3;
  voiceIn.connect(leveler);
  leveler.connect(voiceGain);
  leveler.connect(roomGain);

  const sources = [];
  const { beat, loop } = project;
  const beatSource = startBeat(ctx, beat, loop, beatGain, when, from);
  if (beatSource) sources.push(beatSource);
  const takeGains = new Map();
  for (const take of project.takes) {
    const span = takeSpan(take);
    const begin = Math.max(span.from, from);
    if (begin >= span.to) continue;
    const source = ctx.createBufferSource();
    source.buffer = take.buffer;
    const node = gain(take.muted ? 0 : take.volume, take.dry ? out : voiceIn);
    source.connect(node);
    if (take.repeat > 1) {
      source.loop = true;
      source.loopStart = take.trimStart;
      source.loopEnd = take.buffer.duration - take.trimEnd;
    }
    source.start(when + begin - from, take.trimStart + ((begin - span.from) % passLength(take)), span.to - begin);
    sources.push(source);
    takeGains.set(take, node);
  }
  return { out, sources, beatSource, beatGain, voiceGain, roomGain, takeGains };
}

export function createEngine(getProject, onChange) {
  let graph = null;
  let startedAt = 0; // čas zvuku, kdy zazní pozice `origin`
  let origin = 0;
  let timer = null;
  let recording = null;
  let clicks = null;
  let counted = false; // přehrávání začalo odpočtem

  const time = () => (graph ? origin + audioContext().currentTime - startedAt : origin);

  function silence() {
    if (!graph) return;
    clicks?.disconnect(); // nedohraný odpočet
    clicks = null;
    clearInterval(timer);
    graph.sources.forEach((s) => s.stop());
    graph.out.disconnect();
    graph = null;
  }

  function start(from, delay = 0.06, withCount = false) {
    silence();
    counted = withCount;
    const ctx = audioContext();
    ctx.resume();
    origin = from;
    startedAt = ctx.currentTime + delay;
    graph = connect(ctx, getProject(), startedAt, from);
    timer = setInterval(() => {
      const { end, repeat } = getProject();
      if (recording || !end || time() < end) return;
      if (repeat) start(0);
      else {
        silence();
        origin = 0;
        onChange();
      }
    }, 50);
    onChange();
  }

  function pause() {
    const t = Math.max(0, time(), counted ? origin : 0);
    silence();
    origin = t;
    onChange();
  }

  function click(ctx, when, high) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = high ? 1500 : 1000;
    gain.gain.setValueAtTime(0.4, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
    osc.connect(gain).connect(clicks);
    osc.start(when);
    osc.stop(when + 0.07);
  }

  /** Odpočítá čtyři doby a nahrává od aktuální pozice. */
  async function record() {
    const from = Math.max(0, time());
    silence();
    origin = from;
    const ctx = audioContext();
    ctx.resume();
    sessionType('play-and-record');
    const session = { chunks: [], frame: null, from };
    recording = session;
    onChange();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      await ctx.audioWorklet.addModule('recorder-worklet.js');
      if (recording !== session) return closeMic(session); // mezitím zrušeno
      await ctx.resume();
    } catch (error) {
      closeMic(session);
      if (recording === session) recording = null;
      onChange();
      throw error;
    }
    session.input = ctx.createMediaStreamSource(session.stream);
    session.node = new AudioWorkletNode(ctx, 'recorder', { channelCount: 1, channelCountMode: 'explicit' });
    session.sink = ctx.createGain();
    session.sink.gain.value = 0;
    session.input.connect(session.node).connect(session.sink).connect(ctx.destination);
    session.node.port.onmessage = ({ data }) => {
      session.frame ??= data.frame;
      session.chunks.push(data.samples);
    };
    startCounted(from);
  }

  /** Čtyři ťuknutí v tempu a pak teprve začátek. */
  function startCounted(from) {
    silence();
    const ctx = audioContext();
    ctx.resume();
    const beat = 60 / getProject().bpm;
    clicks = ctx.createGain();
    clicks.connect(ctx.destination);
    for (let i = 0; i < 4; i++) click(ctx, ctx.currentTime + 0.15 + i * beat, i === 0);
    start(from, 0.15 + 4 * beat, true);
  }

  function closeMic(session) {
    session.input?.disconnect();
    session.node?.disconnect();
    session.sink?.disconnect();
    session.stream?.getTracks().forEach((t) => t.stop());
    sessionType('playback');
  }

  /** Vrátí { start, blob } nebo null, když se nic nenahrálo. */
  function finishRecording() {
    const session = recording;
    if (!session) return null;
    const ctx = audioContext();
    const beganAt = startedAt;
    recording = null;
    closeMic(session);
    silence();
    origin = session.from;
    onChange();
    if (session.frame === null) return null;

    const samples = new Float32Array(session.chunks.reduce((n, c) => n + c.length, 0));
    session.chunks.reduce((at, c) => (samples.set(c, at), at + c.length), 0);
    // Zpěvák slyší beat se zpožděním výstupu a mikrofon přidá své vlastní.
    const latency = (ctx.outputLatency || ctx.baseLatency || 0) + (session.stream.getAudioTracks()[0].getSettings().latency || 0);
    const skip = Math.max(0, Math.round((beganAt + latency) * ctx.sampleRate - session.frame));
    const voice = samples.subarray(skip);
    if (voice.length < ctx.sampleRate * 0.3) return null;
    return { start: session.from, blob: encodeWav([voice], ctx.sampleRate) };
  }

  return {
    time,
    playing: () => graph !== null,
    recording: () => recording !== null,
    /** Sekundy do konce odpočtu. */
    countIn: () => (counted && graph ? Math.max(0, startedAt - audioContext().currentTime) : 0),
    record,
    finishRecording,
    playCounted: startCounted,
    toggle: () => (graph ? pause() : start(origin)),
    stop: () => graph && pause(),
    seek: (t) => {
      if (graph) start(Math.max(0, t));
      else {
        origin = Math.max(0, t);
        onChange();
      }
    },
    /** Po změně střihu nebo beatu přehraje dál s novým nastavením. */
    refresh: () => graph && !recording && start(Math.max(0, time(), counted ? origin : 0)),
    /** Vymění upravený beat ve stejném tempu bez přerušení. */
    swapBeat: () => {
      if (!graph || recording) return;
      const ctx = audioContext();
      const when = Math.max(startedAt, ctx.currentTime + 0.03);
      const { beat, loop } = getProject();
      graph.beatSource?.stop(when);
      graph.beatSource = startBeat(ctx, beat, loop, graph.beatGain, when, origin + when - startedAt);
      if (graph.beatSource) graph.sources.push(graph.beatSource);
    },
    /** Hlasitosti se mění plynule za běhu. */
    updateLevels: () => {
      if (!graph) return;
      const { mix } = getProject();
      const now = audioContext().currentTime;
      const set = (node, value) => node.gain.setTargetAtTime(value, now, 0.02);
      set(graph.beatGain, mix.beat);
      set(graph.voiceGain, mix.voice);
      set(graph.roomGain, mix.room);
      graph.takeGains.forEach((node, take) => set(node, take.muted ? 0 : take.volume));
    },
  };
}

const previews = new Map(); // různé zvuky smí znít přes sebe, stejný se spustí znovu
/** Přehraje jeden zvuk mimo skladbu. */
export function playSample(buffer, volume = 0.8, pitch = 0) {
  const ctx = audioContext();
  ctx.resume();
  previews.get(buffer)?.stop();
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  source.playbackRate.value = 2 ** (pitch / 12);
  gain.gain.value = volume;
  source.connect(gain).connect(ctx.destination);
  source.onended = () => previews.get(buffer) === source && previews.delete(buffer);
  source.start();
  previews.set(buffer, source);
}
export function stopSamples() {
  previews.forEach((source) => source.stop());
  previews.clear();
}

/** Vykreslí úsek skladby do AudioBufferu. */
export async function renderSong(project, from, to, fade) {
  const sampleRate = 44100;
  const length = to - from;
  const ctx = new OfflineAudioContext(2, Math.ceil(length * sampleRate), sampleRate);
  const { out } = connect(ctx, project, 0, from);
  if (fade) {
    const fadeLength = Math.min(4, length / 2);
    out.gain.setValueAtTime(1, length - fadeLength);
    out.gain.linearRampToValueAtTime(0, length);
  }
  return ctx.startRendering();
}

import { Mp3Encoder } from './vendor/lamejs/lamejs.js';

const toInt16 = (samples) => {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  return out;
};

self.onmessage = ({ data: { channels, sampleRate } }) => {
  const encoder = new Mp3Encoder(channels.length, sampleRate, 192);
  const pcm = channels.map(toInt16);
  const parts = [];
  const block = 1152 * 20;
  for (let at = 0; at < pcm[0].length; at += block) {
    parts.push(new Uint8Array(encoder.encodeBuffer(...pcm.map((c) => c.subarray(at, at + block)))));
  }
  parts.push(new Uint8Array(encoder.flush()));
  self.postMessage(new Blob(parts, { type: 'audio/mpeg' }));
};

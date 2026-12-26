// Posílá syrový zvuk mikrofonu i s číslem prvního vzorku na hodinách zvuku.
class Recorder extends AudioWorkletProcessor {
  process([input]) {
    if (input[0]) this.port.postMessage({ frame: currentFrame, samples: input[0].slice() });
    return true;
  }
}
registerProcessor('recorder', Recorder);

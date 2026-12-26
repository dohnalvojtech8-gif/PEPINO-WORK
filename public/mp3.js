/** Zakóduje kanály (Float32Array) do MP3 na pozadí, aby se obrazovka nezasekla. */
export function encodeMp3(channels, sampleRate) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./mp3-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('MP3 se nepodařilo vytvořit.'));
    };
    worker.postMessage({ channels, sampleRate });
  });
}

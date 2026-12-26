// Vložené přehrávače YouTube a Spotify.
// Každý má: time() v sekundách, playing(), length(), toggle(), seek(), stop(), destroy().

export function parseLink(input) {
  const text = input.trim();
  const spotify = text.match(
    /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?|^spotify:)(track|album|playlist|episode)[/:]([A-Za-z0-9]{22})/,
  );
  if (spotify) return { type: 'spotify', id: `spotify:${spotify[1]}:${spotify[2]}` };
  const youtube = text.match(
    /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})(?![\w-])/,
  );
  return youtube ? { type: 'youtube', id: youtube[1] } : null;
}

const apis = {};
function loadApi(name, src, callbackName) {
  apis[name] ??= new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(), 15000);
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      delete apis[name];
      script.remove();
      reject(new Error(`Přehrávač ${name} se nepodařilo načíst. Zkontroluj připojení a zkus to znovu.`));
    };
    window[callbackName] = (api) => {
      clearTimeout(timer);
      resolve(api);
    };
    script.src = src;
    script.onerror = fail;
    document.head.append(script);
  });
  return apis[name];
}

export async function youtubeSource(host, id, { onChange, onError }) {
  await loadApi('YouTube', 'https://www.youtube.com/iframe_api', 'onYouTubeIframeAPIReady');
  const slot = document.createElement('div');
  host.replaceChildren(slot);
  let ready = false;
  let isPlaying = false;
  const player = new window.YT.Player(slot, {
    videoId: id,
    width: '100%',
    height: '100%',
    playerVars: { playsinline: 1, origin: location.origin },
    events: {
      onReady: () => {
        ready = true;
        onChange();
      },
      onStateChange: (e) => {
        isPlaying = e.data === 1;
        onChange();
      },
      onError: (e) =>
        onError(
          [101, 150].includes(e.data)
            ? 'Autor tohoto videa nepovolil přehrávání mimo YouTube. Zkus jiné nahrání stejného beatu.'
            : 'Tohle video se nepodařilo přehrát. Zkontroluj odkaz.',
        ),
    },
  });
  return {
    time: () => (ready ? player.getCurrentTime() : 0),
    length: () => (ready && player.getDuration()) || 0,
    playing: () => isPlaying,
    toggle: () => ready && (isPlaying ? player.pauseVideo() : player.playVideo()),
    seek: (t) => ready && player.seekTo(t, true),
    stop: () => ready && player.pauseVideo(),
    destroy: () => player.destroy(),
  };
}

export async function spotifySource(host, uri, { onChange }) {
  const api = await loadApi('Spotify', 'https://open.spotify.com/embed/iframe-api/v1', 'onSpotifyIframeApiReady');
  const slot = document.createElement('div');
  host.replaceChildren(slot);
  let position = 0;
  let length = 0;
  let stamp = 0;
  let isPlaying = false;
  const controller = await new Promise((resolve) =>
    api.createController(slot, { uri, width: '100%', height: 152 }, resolve),
  );
  controller.addListener('playback_update', ({ data }) => {
    position = data.position / 1000;
    length = data.duration / 1000 || 0;
    stamp = performance.now();
    const now = !data.isPaused && !data.isBuffering;
    if (now !== isPlaying) {
      isPlaying = now;
      onChange();
    }
  });
  return {
    // Spotify hlásí polohu jen občas, mezi hlášeními ji dopočítáváme.
    time: () => position + (isPlaying ? (performance.now() - stamp) / 1000 : 0),
    length: () => length,
    playing: () => isPlaying,
    toggle: () => controller.togglePlay(),
    seek: (t) => controller.seek(Math.round(t)),
    stop: () => controller.pause(),
    destroy: () => controller.destroy(),
  };
}

// Galerie zvuků. Původ a licence jsou v sounds/CREDITS.md.

const list = (text) =>
  text.trim().split('\n').map((line) => {
    const [id, name] = line.trim().split('|');
    return { id, name };
  });

export const GALLERY = {
  '808': list(`
    808_kick|808 kopák
    808_kick_long|808 dlouhý kopák
    808_bass|808 basa
    808_bass_low|808 basa hluboká
    808_bass_drive|808 basa zkreslená
    808_snare|808 snare
    808_clap|808 clap
    808_rim|808 rim
    808_hat|808 hi-hat
    808_hat_open|808 hi-hat otevřená
    808_crash|808 crash
    808_cowbell|808 cowbell
    808_tom_low|808 tom nízký
    808_tom_mid|808 tom střední
    808_tom_high|808 tom vysoký
    808_clave|808 clave
    808_shaker|808 shaker`),
  Kopáky: list(`
    bd_808|Osmička
    bd_fat|Tlustý
    bd_boom|Boom
    bd_haus|House
    bd_tek|Techno
    bd_klub|Klub
    bd_pure|Čistý
    bd_gas|Gas
    bd_sone|Sone
    bd_zome|Zome
    bd_zum|Zum
    bd_ada|Krátký
    drum_heavy_kick|Těžký
    drum_bass_hard|Živý silný
    drum_bass_soft|Živý jemný
    elec_hollow_kick|Dutý
    elec_soft_kick|Měkký`),
  'Snare a clap': list(`
    sn_dub|Dub snare
    sn_dolf|Dolf snare
    sn_generic|Základní snare
    sn_zome|Zome snare
    drum_snare_hard|Živý snare silný
    drum_snare_soft|Živý snare jemný
    elec_snare|Elektro snare
    elec_hi_snare|Snare vysoký
    elec_mid_snare|Snare střední
    elec_lo_snare|Snare nízký
    elec_filt_snare|Snare s filtrem
    perc_snap|Lusknutí 1
    perc_snap2|Lusknutí 2`),
  Činely: list(`
    drum_cymbal_closed|Hi-hat zavřená
    drum_cymbal_pedal|Hi-hat pedál
    drum_cymbal_open|Hi-hat otevřená
    drum_cymbal_soft|Činel jemný
    drum_cymbal_hard|Činel silný
    drum_splash_soft|Splash jemný
    drum_splash_hard|Splash silný
    elec_cymbal|Elektro činel`),
  Perkuse: list(`
    drum_tom_hi_hard|Tom vysoký
    drum_tom_mid_hard|Tom střední
    drum_tom_lo_hard|Tom nízký
    elec_fuzz_tom|Fuzz tom
    drum_cowbell|Cowbell
    elec_wood|Dřívko
    elec_triangle|Triangl
    elec_tick|Tik
    elec_bong|Bong
    perc_impact1|Úder 1
    perc_impact2|Úder 2`),
  Basy: list(`
    bass_hit_c|Úder
    bass_hard_c|Tvrdá
    bass_thick_c|Hutná
    bass_trance_c|Trance
    bass_drop_c|Drop
    bass_woodsy_c|Dřevitá
    bass_voxy_c|Hlasová
    bass_voxy_hit_c|Hlasová krátká
    bass_dnb_f|Drum and bass`),
  Melodie: list(`
    ambi_piano|Piano
    ambi_choir|Sbor
    ambi_glass_rub|Sklo
    elec_bell|Zvonek
    elec_chime|Zvonkohra
    elec_ping|Ping
    elec_blip|Blip
    elec_pop|Pop
    elec_twang|Struna
    perc_bell|Zvon
    guit_harmonics|Kytara flažolety
    guit_e_slide|Kytara slide
    guit_em9|Kytara akord`),
  Efekty: list(`
    vinyl_scratch|Scratch
    vinyl_backspin|Backspin
    vinyl_rewind|Přetočení desky
    vinyl_hiss|Praskání desky
    misc_cineboom|Filmový úder
    ambi_dark_woosh|Temný přelet
    ambi_swoosh|Přelet
    perc_swoosh|Švih
    perc_swash|Švihnutí
    ambi_drone|Drone
    ambi_haunted_hum|Strašidelný tón
    perc_till|Pokladna
    perc_door|Dveře
    misc_crow|Vrána`),
};

const names = new Map(Object.values(GALLERY).flat().map((s) => [s.id, s.name]));
export const soundName = (id, own = []) => names.get(id) ?? own.find((s) => s.id === id)?.name ?? 'Chybějící zvuk';
export const isBuiltIn = (id) => names.has(id);

/** Načítá zvuky až při prvním použití. `loadOwn(id)` vrací Blob vlastního zvuku. */
export function createSoundLoader(decode, loadOwn) {
  const loading = new Map();
  return {
    get(id) {
      if (!loading.has(id)) {
        const load = async () => {
          if (!isBuiltIn(id)) {
            const blob = await loadOwn(id);
            if (!blob) throw new Error('Vlastní zvuk už v prohlížeči není.');
            return decode(await blob.arrayBuffer());
          }
          const response = await fetch(`sounds/${id}.wav`);
          if (!response.ok) throw new Error('Zvuk se nepodařilo stáhnout.');
          return decode(await response.arrayBuffer());
        };
        const promise = load();
        promise.catch(() => loading.delete(id)); // příště to zkusí znovu
        loading.set(id, promise);
      }
      return loading.get(id);
    },
    put: (id, buffer) => loading.set(id, Promise.resolve(buffer)),
    forget: (id) => loading.delete(id),
  };
}

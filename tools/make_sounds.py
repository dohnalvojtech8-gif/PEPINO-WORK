"""Vyrobí public/sounds/: syntetické 808 a zkrácené CC0 zvuky ze Sonic Pi.

Použití: python3 tools/make_sounds.py <složka samples/SonicPi>
Složka je součástí npm balíčku node-red-contrib-music 2.2.0. Vyžaduje ffmpeg, numpy a scipy.
"""
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

SR = 44100
SOURCE = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / "public" / "sounds"
rng = np.random.default_rng(808)

# název ze Sonic Pi: největší délka v sekundách
SONIC_PI = {
    **dict.fromkeys("bd_808 bd_ada bd_boom bd_fat bd_gas bd_haus bd_klub bd_pure bd_sone bd_tek bd_zome bd_zum "
                    "drum_bass_hard drum_bass_soft drum_heavy_kick elec_hollow_kick elec_soft_kick".split(), 1.2),
    **dict.fromkeys("sn_dolf sn_dub sn_generic sn_zome drum_snare_hard drum_snare_soft elec_snare elec_hi_snare "
                    "elec_mid_snare elec_lo_snare elec_filt_snare perc_snap perc_snap2".split(), 1.0),
    **dict.fromkeys("drum_cymbal_closed drum_cymbal_pedal drum_cymbal_soft drum_cymbal_open drum_cymbal_hard "
                    "drum_splash_soft drum_splash_hard elec_cymbal".split(), 2.0),
    **dict.fromkeys("drum_tom_hi_hard drum_tom_mid_hard drum_tom_lo_hard drum_cowbell elec_fuzz_tom elec_wood "
                    "elec_triangle elec_tick elec_bong perc_impact1 perc_impact2".split(), 1.2),
    **dict.fromkeys("bass_hit_c bass_hard_c bass_thick_c bass_trance_c bass_drop_c bass_woodsy_c bass_voxy_c "
                    "bass_voxy_hit_c bass_dnb_f".split(), 3.0),
    **dict.fromkeys("ambi_piano ambi_choir ambi_glass_rub elec_bell elec_chime elec_ping elec_blip elec_pop elec_twang "
                    "guit_harmonics guit_e_slide guit_em9 perc_bell".split(), 4.0),
    **dict.fromkeys("vinyl_scratch vinyl_backspin vinyl_rewind vinyl_hiss misc_cineboom misc_crow perc_door "
                    "perc_swoosh perc_swash perc_till ambi_dark_woosh ambi_swoosh ambi_drone ambi_haunted_hum".split(), 4.0),
}


def finish(x, limit):
    """Ořízne ticho na začátku, zkrátí, zeslabí konec a srovná hlasitost."""
    loud = np.flatnonzero(np.abs(x) > 0.01 * np.abs(x).max())
    x = x[max(0, loud[0] - 20):loud[-1] + 1][:int(limit * SR)].astype(float)
    tail = min(len(x) // 3, int(0.25 * SR)) if len(x) >= limit * SR - 1 else min(len(x) // 4, 200)
    x[-tail:] *= np.linspace(1, 0, tail) ** 2
    return x / np.abs(x).max() * 0.9


def save(name, x, limit):
    wavfile.write(OUT / f"{name}.wav", SR, (finish(x, limit) * 32767).astype(np.int16))


def time(seconds):
    return np.arange(int(seconds * SR)) / SR


def noise(seconds, low, high):
    return sosfilt(butter(4, [low, high], "band", fs=SR, output="sos"), rng.uniform(-1, 1, int(seconds * SR)))


def boom(seconds, start, end, drop, decay, drive):
    t = time(seconds)
    phase = 2 * np.pi * (end * t + (start - end) * drop * (1 - np.exp(-t / drop)))
    return np.tanh(drive * np.sin(phase) * np.exp(-t / decay)) * np.minimum(1, t / 0.001)


def metal(seconds, decay):
    """Šest obdélníkových oscilátorů, základ činelů a zvonce 808."""
    t = time(seconds)
    tones = sum(np.sign(np.sin(2 * np.pi * f * t)) for f in (205.3, 304.4, 369.6, 522.7, 540, 800))
    return sosfilt(butter(4, 7000, "high", fs=SR, output="sos"), tones) * np.exp(-t / decay)


def tr808():
    c1 = 32.703
    yield "808_kick", boom(0.6, 170, 50, 0.018, 0.14, 1.5)
    yield "808_kick_long", boom(1.6, 160, 46, 0.02, 0.5, 1.6)
    yield "808_bass", boom(2.5, 130, c1 * 2, 0.02, 0.9, 1.4)
    yield "808_bass_low", boom(2.5, 110, c1 * 1.5, 0.02, 1.0, 2)
    yield "808_bass_drive", boom(2.5, 180, c1 * 2, 0.02, 0.9, 6)
    t = time(0.35)
    body = np.sin(2 * np.pi * 180 * t) * np.exp(-t / 0.05) + 0.6 * np.sin(2 * np.pi * 330 * t) * np.exp(-t / 0.03)
    yield "808_snare", body + 1.3 * noise(0.35, 1500, 12000) * np.exp(-t / 0.07)
    t = time(0.4)
    bursts = sum(np.where(t >= d, np.exp(-np.maximum(0, t - d) / 0.006), 0) for d in (0, 0.011, 0.022))
    yield "808_clap", noise(0.4, 800, 3500) * (bursts + np.where(t >= 0.03, np.exp(-np.maximum(0, t - 0.03) / 0.07), 0))
    t = time(0.08)
    yield "808_rim", (np.sin(2 * np.pi * 1700 * t) + np.sin(2 * np.pi * 460 * t)) * np.exp(-t / 0.008)
    yield "808_hat", metal(0.12, 0.022)
    yield "808_hat_open", metal(0.7, 0.18)
    yield "808_crash", metal(2.0, 0.5) + 0.8 * noise(2.0, 5000, 14000) * np.exp(-time(2.0) / 0.5)
    t = time(0.5)
    bell = np.sign(np.sin(2 * np.pi * 540 * t)) + np.sign(np.sin(2 * np.pi * 800 * t))
    bell = sosfilt(butter(2, [600, 3500], "band", fs=SR, output="sos"), bell)
    yield "808_cowbell", bell * (0.6 * np.exp(-t / 0.015) + 0.4 * np.exp(-t / 0.12))
    for name, f in (("low", 85), ("mid", 125), ("high", 175)):
        yield f"808_tom_{name}", boom(0.7, f * 1.5, f, 0.04, 0.16, 1.1)
    t = time(0.06)
    yield "808_clave", np.sin(2 * np.pi * 2500 * t) * np.exp(-t / 0.012)
    t = time(0.09)
    yield "808_shaker", noise(0.09, 5000, 15000) * np.minimum(t / 0.02, 1) * np.exp(-t / 0.025)


OUT.mkdir(exist_ok=True)
for name, x in tr808():
    save(name, x, 2.5)

readme = (SOURCE / "README.md").read_text()
links = {m[0].replace("_", ""): m[1] for m in re.findall(r"`:(\w+)`\s*-\s*(https?://[^\s<]+)", readme)}
credits = []
for name, limit in SONIC_PI.items():
    link = links[name.replace("_", "")]  # bez uvedeného zdroje zvuk nepoužijeme
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", SOURCE / f"{name}.flac", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    save(name, np.frombuffer(raw, np.float32), limit)
    credits.append(f"- `{name}`: {link}")

(OUT / "CREDITS.md").write_text(
    "# Původ zvuků\n\n"
    "Zvuky `808_*` jsou syntetické, vyrobil je `tools/make_sounds.py`. Nejsou to nahrávky Roland TR-808.\n\n"
    "Ostatní pocházejí z Freesound přes sbírku projektu Sonic Pi a jejich autoři je uvolnili pod\n"
    "[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Tady jsou zkrácené a srovnané na stejnou hlasitost.\n\n"
    + "\n".join(credits) + "\n")

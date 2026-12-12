"""Deterministic underwater sound design for KAIKO-9.

Run with Blender's Python 3.11 (numpy). Set FFMPEG to a build with libmp3lame.
On macOS --fetch-ffmpeg can use a temporary, checksum-pinned imageio binary
when only Playwright's video-only ffmpeg is available. No WAV files needed.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import os
import platform
import shutil
import subprocess
import tempfile
import zipfile
from contextlib import contextmanager
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[1] / "public/assets/audio"
SR = 48000
TAU = 2 * np.pi
rng = np.random.default_rng(9)


def timeline(seconds):
    return np.arange(round(seconds * SR)) / SR


def standard(x):
    return x / max(1e-10, np.sqrt(np.mean(x * x)))


def water(n, low, high, slope=1):
    """Band-limited periodic Gaussian noise, with soft octave shoulders."""
    hz = np.fft.rfftfreq(n, 1 / SR)
    amp = (1 + (hz / high) ** 8) ** -.5
    amp *= (1 + (low / np.maximum(1, hz)) ** 8) ** -.5
    amp *= (1 + hz / low) ** (-slope * .5)
    amp[0] = 0
    z = rng.normal(size=len(hz)) + 1j * rng.normal(size=len(hz))
    return standard(np.fft.irfft(z * amp, n=n))


def arc(t, start, end, attack, release):
    """Cosine gate with separate attack and decay, zero outside the interval."""
    a = np.clip((t - start) / attack, 0, 1)
    b = np.clip((end - t) / release, 0, 1)
    return (np.sin(a * np.pi / 2) * np.sin(b * np.pi / 2)) ** 2


def orbit(t, cycles, phase=0.):
    return np.sin(TAU * cycles * t * SR / len(t) + phase)


def tone(t, frequency, phase=0.):
    return orbit(t, round(frequency * len(t) / SR), phase)


def stereo(mid, side):
    return np.stack((mid + side, mid - side), axis=1)


def place(dst, signal, seconds, wrap=False):
    index = round(seconds * SR)
    size = min(len(signal), len(dst) - index)
    if size > 0:
        dst[index:index + size] += signal[:size]
    if wrap and size < len(signal):
        dst[:len(signal) - size] += signal[size:]


def canyon(signal, mix, decay, size=1.0):
    """Independent stereo early reflections and a diffuse, dark late field."""
    n = len(signal)
    fft_n = 1 << (2 * n - 1).bit_length()
    spectrum = np.fft.rfft(signal, n=fft_n)
    hz = np.fft.rfftfreq(fft_n, 1 / SR)
    out = np.zeros((n, 2))
    for ear, sign in enumerate((-1, 1)):
        path = np.zeros(n)
        for delay, level, pan in ((.054, .31, -.55), (.157, .47, .64),
                                  (.361, .36, -.8), (.593, .24, .2),
                                  (.919, .18, -.22), (1.41, .12, .75)):
            delay *= size
            index = round((delay + pan * sign * .00036) * SR)
            if index < n:
                path[index] += level * (1 + pan * sign * .42)
        t = np.arange(n) / SR
        tail = rng.normal(size=n) * np.exp(-t / decay)
        tail *= np.clip((t - .032 * size) / .2, 0, 1) ** 2
        path += .52 * tail / max(np.linalg.norm(tail), 1e-9)
        response = np.fft.rfft(path, n=fft_n) / (1 + (hz / 2100.) ** 4)
        out[:, ear] = signal + mix * np.fft.irfft(spectrum * response, n=fft_n)[:n]
    return out


def abyss():
    t = timeline(23.04)
    n = len(t)
    # Long pressure tides, distant striations moving at unlike rates.
    tide = .88 + .23 * orbit(t, 2) - .12 * orbit(t, 5, 2.1)
    mid = .6 * water(n, 24, 84) * tide + .28 * water(n, 51, 235)
    mid += .11 * water(n, 140, 1120, 2) * (1 + .38 * orbit(t, 3))
    mid += .4 * tone(t, 38.3, .7 * orbit(t, 2)) * tide
    mid += .23 * tone(t, 57.48, 1.4 * orbit(t, 1)) + .13 * tone(t, 76.5)
    for i, hz in enumerate((96.1, 114.9, 144.3, 172.3, 229.6, 344.9)):
        mid += (.13 / (1 + i * .6) * tone(t, hz, 2 * orbit(t, 1 + i % 3))
                * (1 + orbit(t, 2 + i, i)))
    for _ in range(6):
        d = rng.uniform(2.5, 6.4)
        u = timeline(d)
        wave = (.5 * water(len(u), 28, 96) + .14 * water(len(u), 80, 430))
        wave *= arc(u, 0, d, .6, d * .83)
        place(mid, wave, rng.uniform(0, n / SR), wrap=True)
    side = .145 * water(n, 82, 550) + .054 * water(n, 300, 1750)
    side += .07 * tone(t, 115.06, orbit(t, 3)) * orbit(t, 2)
    return stereo(mid, side)


def thruster():
    t = timeline(6.912)
    n = len(t)
    # Electric shaft, five blades and a slightly eccentric bearing.
    shaft = TAU * round(18.4 * n / SR) * t * SR / n + .048 * orbit(t, 7) + .15 * orbit(t, 2)
    blades = 5 * shaft + .078 * np.sin(shaft)
    mid = .18 * np.sin(2 * shaft) + .12 * np.sin(3 * shaft + 1.1)
    mid += .32 * np.sin(blades) + .12 * np.sin(2 * blades) + .043 * np.sin(4 * blades + 1.)
    mid += .34 * water(n, 54, 205) * (1 + .12 * np.sin(shaft))
    mid += .18 * water(n, 192, 1400) * (1 + .32 * np.sin(blades) + .11 * orbit(t, 9))
    return stereo(mid, .096 * water(n, 90, 770) + .045 * np.sin(blades + .21))


def bubble_cloud(t, count, pitch):
    out = np.zeros((len(t), 2))
    for _ in range(count):
        at = rng.uniform(0., len(t) / SR)
        hz = pitch * np.exp(rng.uniform(-.95, 1.15))
        life = rng.uniform(7., 24.) / hz
        u = timeline(life * 6.)
        # Rising resonance of a newly detached, contracting air cavity.
        phase = TAU * hz * (u - .28 * life * (1 - np.exp(-u / life)))
        droplet = np.sin(phase) * (1 - np.exp(-hz * u * .7)) * np.exp(-u / life)
        droplet *= rng.uniform(.17, 1.) * np.sqrt(pitch / hz)
        pan = rng.uniform(-.72, .72)
        place(out, stereo(droplet, droplet * pan), at, wrap=True)
    return out


def ballast():
    t = timeline(6.912)
    n = len(t)
    air = .57 * water(n, 90, 500) + .26 * water(n, 380, 2010, 1.5)
    cloud = bubble_cloud(t, 780, 734) + .42 * bubble_cloud(t, 360, 1320)
    breath = .84 + .19 * orbit(t, 5, 1) + .16 * orbit(t, 8) + .12 * orbit(t, 17)
    return (cloud + stereo(air, .16 * water(n, 210, 1280))) * breath[:, None]


def vent():
    t = timeline(9.216)
    n = len(t)
    steam = .81 + .14 * orbit(t, 7) + .08 * orbit(t, 21) + .15 * orbit(t, 3, 2)
    core = .68 * water(n, 22, 113) + .32 * water(n, 88, 287)
    core += (.24 * water(n, 190, 1090) + .09 * water(n, 900, 2900)) * steam
    core += .21 * np.tanh(2 * water(n, 34, 89))
    return stereo(core, .17 * water(n, 94, 760)) + .21 * bubble_cloud(t, 630, 370)


def ping():
    t = timeline(4.32)
    # A short piezo attack, a stable fundamental and a ringing transducer body.
    phase = TAU * (1350 * t + .095 * (1 - np.exp(-t / .003)))
    dry = np.sin(phase) * arc(t, 0, .182, .0028, .088) * (.79 + .21 * np.exp(-t / .02))
    dry += .32 * np.sin(phase) * np.exp(-t / .23) * arc(t, 0, 1.4, .053, .19)
    dry += (.17 * np.sin(phase * 2.003) + .14 * np.sin(phase * .5)
            + .13 * water(len(t), 730, 3330)) * np.exp(-t / .024) * (1 - np.exp(-t / .001))
    return canyon(dry, .8, .83)


def creak(version):
    t = timeline(3.84 if version == 1 else 4.32)
    dry = np.zeros_like(t)
    # Slip-stick excitation of a stressed shell. Each plate rings independently.
    strikes = ((.004, 1.), (.132, .44), (.331, .23), (.88, .65), (1.205, .26))
    if version == 2:
        strikes = ((.005, .42), (.38, .32), (.477, 1.), (.534, .32), (1.18, .55), (1.45, .22))
    for at, strength in strikes:
        u = timeline(1.2)
        hit = np.zeros_like(u)
        for freq in (61., 93., 155., 263., 429., 690., 1123., 2122.):
            f = freq * (.83 if version == 1 else 1.14) * rng.uniform(.991, 1.009)
            tau = rng.uniform(.08, .31) * (130 / f) ** .37
            hit += (np.sin(TAU * f * (u + .0011 * np.exp(-u / .027))) *
                    np.exp(-u / tau) * (91. / f) ** .35)
        hit += 1.4 * water(len(u), 110, 2420) * np.exp(-u / .026)
        hit *= (1 - np.exp(-u / .0014)) * strength
        place(dry, hit, at)
    strain = arc(t, .033, 1.88, .26, .84) * (1 + .37 * np.sin(81 * t + 5 * np.sin(12 * t)))
    f0 = (78 if version == 1 else 105) + (14 if version == 1 else -18) * np.sin(2.9 * t)
    phase = TAU * np.cumsum(f0 + 1.3 * np.sin(41 * t)) / SR
    dry += strain * (.41 * np.sin(phase) + .22 * np.sin(3.024 * phase)
                     + .071 * np.sin(6.19 * phase) + .28 * water(len(t), 87, 477))
    return canyon(dry, .48, .64, .61)


def leviathan():
    t = timeline(8.64)
    body = arc(t, 0, 5.41, .64, 2.04)
    # Breath, infrasonic chest resonance and vocal formants drifting across partials.
    f0 = np.interp(t, [0, .57, 1.66, 2.7, 4.1, 5.4, 8.64], [34, 45, 53, 37, 29, 27, 27])
    f0 += .69 * np.sin(12.7 * t) + .43 * np.sin(25.36 * t) + .25 * water(len(t), 1, 6)
    phi = TAU * np.cumsum(f0) / SR
    dry = .23 * np.sin(phi / 2) + .66 * np.sin(phi) + .34 * np.sin(2 * phi)
    for k in range(3, 21):
        hz = f0 * k
        filter1 = np.exp(-((hz - 180 - 35 * np.sin(2.2 * t)) / 48) ** 2)
        filter2 = np.exp(-((hz - 472 - 95 * np.sin(1.1 * t)) / 101) ** 2)
        dry += (.14 * filter1 + .052 * filter2) * np.sin(k * phi + rng.uniform(0, TAU))
    dry *= body * (1 + .12 * np.sin(17.3 * t + 1.2 * np.sin(7.45 * t)))
    dry += .16 * water(len(t), 36, 250) * arc(t, 0, 6.25, .42, 3.6)
    dry += .18 * np.sin(.73 * phi + 2 * np.sin(6 * t)) * arc(t, 3.05, 6.3, .54, 1.7)
    return canyon(dry, .83, 1.19, 1.68)


def scan():
    t = timeline(2.304)
    out = np.zeros((len(t), 2))
    for i in range(16):
        u = timeline(.132)
        f = (676, 901, 1352, 1014)[i % 4]
        lock = np.sin(TAU * f * u) * np.exp(-u / (.042 if i % 4 == 0 else .019))
        lock += .33 * water(len(u), 1100, 3050) * np.exp(-u / .009)
        lock *= arc(u, 0, .132, .0031, .02) * (1 if i % 4 == 0 else .48)
        place(out, stereo(lock, .18 * (-1) ** i * lock), i * .144 + .03)
    return out


def recovered():
    t = timeline(2.304)
    notes = np.zeros_like(t)
    for at, f, level in ((.003, 450, .6), (.115, 675, .8), (.237, 900, 1.)):
        u = timeline(1.33)
        phi = TAU * f * u
        key = np.sin(phi) + .16 * np.sin(phi * 2.011) * np.exp(-u / .13)
        key += .23 * np.sin(phi * .5)
        key *= arc(u, 0, 1.33, .004, .2) * np.exp(-u / (.14 + .39 * at))
        place(notes, level * key, at)
    return canyon(notes, .38, .45, .54)


def impact():
    t = timeline(2.88)
    dry = np.zeros_like(t)
    for f, volume, tau in ((41, .82, .29), (88, .56, .17), (139, .38, .127),
                           (279, .26, .3), (481, .15, .28), (730, .07, .12)):
        phase = TAU * f * (t + .015 * (1 - np.exp(-t / .024)))
        dry += volume * np.sin(phase) * np.exp(-t / tau)
    dry += .78 * water(len(t), 77, 675) * np.exp(-t / .12)
    dry += .31 * water(len(t), 539, 1886) * np.exp(-t / .028)
    dry *= 1 - np.exp(-t / .002)
    return canyon(np.tanh(dry * .84), .48, .44, .67)


# Seconds in all loops are integer multiples of a 1152-sample MP3 frame.
ASSETS = {
    'abyss_ambience': (abyss, True, -18),
    'thruster_loop': (thruster, True, -17),
    'ballast_bubbles': (ballast, True, -19),
    'vent_roar': (vent, True, -17),
    'sonar_ping': (ping, False, -22),
    'hull_creak_1': (lambda: creak(1), False, -22),
    'hull_creak_2': (lambda: creak(2), False, -22),
    'leviathan_call': (leviathan, False, -17),
    'scan_loop': (scan, True, -21),
    'scan_complete': (recovered, False, -21),
    'impact_thud': (impact, False, -22),
}


def master(audio, loop, rms_db):
    if loop:
        audio -= audio.mean(axis=0)
        # Rotate to a quiet joint crossing. Flatten the two boundary samples
        # with a 2ms ramp and 1ms guard to absorb MP3 edge ringing.
        energy = np.sum(audio ** 2 + np.roll(audio, 1, axis=0) ** 2, axis=1)
        energy += 2 * np.mean([np.roll(energy, offset) for offset in (-288, -196, -102, 102, 196, 288)], axis=0)
        audio = np.roll(audio, -np.argmin(energy), axis=0)
        ramp = np.r_[np.zeros(48), np.sin(np.linspace(0, np.pi / 2, 96)) ** 2]
        audio[:len(ramp)] *= ramp[:, None]
        audio[-len(ramp):] *= ramp[::-1, None]
    else:
        audio[:40] *= np.linspace(0, 1, 40)[:, None]
        audio[-7200:] *= np.linspace(1, 0, 7200)[:, None] ** 2
    audio *= 10 ** (rms_db / 20) / np.sqrt(np.mean(audio ** 2))
    audio *= min(1, .79 / np.abs(audio).max())
    return audio.astype('<f4')


# SHA-256 hashes of the official imageio-ffmpeg 0.6.0 macOS wheels on PyPI.
MAC_WHEELS = {
    'x86_64': ('da/58/87ef68ac83f4c7690961bce288fd8e382bc5f1513860fc7f90a9c1c1c6bf/'
               'imageio_ffmpeg-0.6.0-py3-none-macosx_10_9_intel.macosx_10_9_x86_64.whl',
               '9d2baaf867088508d4a3458e61eeb30e945c4ad8016025545f66c4b5aaef0a61'),
    'arm64': ('40/5c/f3d8a657d362cc93b81aab8feda487317da5b5d31c0e1fdfd5e986e55d17/'
              'imageio_ffmpeg-0.6.0-py3-none-macosx_11_0_arm64.whl',
              'b1ae3173414b5fc5f538a726c4e48ea97edc0d2cdc11f103afee655c463fa742'),
}


@contextmanager
def encoder(fetch):
    candidates = [os.environ.get('FFMPEG'), shutil.which('ffmpeg'),
                  Path.home() / 'Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac']
    try:
        import imageio_ffmpeg
        candidates.append(imageio_ffmpeg.get_ffmpeg_exe())
    except ImportError:
        pass
    for path in candidates:
        if path and Path(path).is_file():
            formats = subprocess.check_output([path, '-hide_banner', '-encoders'])
            if b'libmp3lame' in formats:
                yield path
                return
    if not fetch or platform.system() != 'Darwin':
        raise SystemExit('Set FFMPEG to a build with libmp3lame or use --fetch-ffmpeg on macOS.')
    wheel, digest = MAC_WHEELS[platform.machine()]
    data = subprocess.check_output(['curl', '-fsSL', '--retry', '2', '--max-time', '120',
                                    'https://files.pythonhosted.org/packages/' + wheel])
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit('Refusing unverified FFmpeg binary.')
    with tempfile.TemporaryDirectory(prefix='.encode-', dir=OUT) as temp:
        path = Path(temp) / 'ffmpeg'
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            name, = (x for x in archive.namelist() if x.startswith('imageio_ffmpeg/binaries/ffmpeg-'))
            path.write_bytes(archive.read(name))
        path.chmod(0o700)
        yield path


def render(ffmpeg, name, make, loop, target):
    global rng
    # Asset-specific seeds allow regenerating any subset independently.
    rng = np.random.default_rng(int.from_bytes(hashlib.sha256(name.encode()).digest()[:8], 'little'))
    pcm = master(make(), loop, target)
    path = OUT / (name + '.mp3')
    command = [ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'error']
    subprocess.run(command + ['-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', 'pipe:0',
                               '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '192k' if loop else '160k',
                               '-write_xing', '1', path], input=pcm.tobytes(), check=True)
    raw = subprocess.check_output(command + ['-i', path, '-f', 'f32le', 'pipe:1'])
    decoded = np.frombuffer(raw, '<f4').reshape(-1, 2)
    rms = 20 * np.log10(np.sqrt(np.mean(decoded ** 2)))
    peak = 20 * np.log10(np.max(np.abs(decoded)))
    seam = np.max(np.abs(decoded[0] - decoded[-1]))
    print(f'{name:20} {len(decoded)/SR:6.3f}s  {path.stat().st_size:7} bytes'
          f'  RMS {rms:6.2f}  peak {peak:6.2f} dBFS  seam {seam:.6f}', flush=True)
    if not (path.stat().st_size > 1000 and pcm.shape == decoded.shape and
            -36 < rms < -12 and -25 < peak < -1 and seam < (.0005 if loop else .005) and
            np.max(np.abs(decoded.mean(axis=0))) < .002):
        raise RuntimeError(f'{path.name}: failed decoded waveform checks')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch-ffmpeg', action='store_true', help='allow pinned macOS encoder download')
    parser.add_argument('assets', nargs='*', help='optional MP3 basenames, default all')
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    with encoder(args.fetch_ffmpeg) as binary:
        for asset in args.assets or ASSETS:
            render(binary, asset, *ASSETS[asset])

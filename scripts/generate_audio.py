"""Render the AUTOBAHN APEX sound bank (Python 3.11 + numpy, no samples).

Run with Blender's Python. Set FFMPEG to a full build with libmp3lame if the
Playwright binary only contains video codecs. imageio-ffmpeg also works.
Pass --verify to re-check the final MP3s without rendering.
"""
from __future__ import annotations

import argparse
import math
import os
from pathlib import Path
import shutil
import subprocess
from typing import Callable

import numpy as np

SR = 44100
TAU = math.tau
OUT = Path(__file__).resolve().parents[1] / 'public/assets/audio'
PLAYWRIGHT = Path.home() / 'Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac'
ENGINES = {
    'engine_idle_on': 850, 'engine_low_on': 1800, 'engine_mid_on': 3300,
    'engine_high_on': 5200, 'engine_redline_on': 7000,
    'engine_low_off': 1800, 'engine_mid_off': 3500, 'engine_high_off': 5500,
}
LOOPS = set(ENGINES) | {'wind_loop', 'traffic_whoosh', 'tire_screech'}
STEREO = set(ENGINES) | {'wind_loop'}
rng = np.random.default_rng(63)


def find_encoder() -> str:
    choices = [os.environ.get('FFMPEG'), str(PLAYWRIGHT), shutil.which('ffmpeg')]
    try:
        import imageio_ffmpeg
        choices.append(imageio_ffmpeg.get_ffmpeg_exe())
    except ImportError:
        pass
    for candidate in choices:
        if candidate and Path(candidate).is_file():
            codecs = subprocess.run([candidate, '-hide_banner', '-encoders'],
                                    capture_output=True, text=True, check=False)
            if 'libmp3lame' in codecs.stdout:
                return candidate
    raise RuntimeError('A full FFmpeg with libmp3lame is required. Set FFMPEG=/path/to/ffmpeg.')


def rms(x):
    return np.sqrt(np.mean(np.square(x)) + 1e-18)


def unit(x):
    return x / rms(x)


def db(v):
    return 20 * np.log10(np.maximum(v, 1e-12))


def t_axis(seconds):
    return np.arange(round(seconds * SR)) / SR


def delay(x, seconds):
    samples = round(SR * seconds)
    return np.pad(x, (samples, 0))[:len(x)]


def filtered(x, lo, hi, order=3):
    f = np.fft.rfftfreq(len(x), 1/SR)
    w = 1 / np.sqrt((1 + (lo / np.maximum(f, .01))**(2*order)) * (1 + (f / hi)**(2*order)))
    return np.fft.irfft(np.fft.rfft(x) * w, n=len(x))


def noise(n, lo, hi, order=3):
    return unit(filtered(rng.normal(size=n), lo, hi, order))


def resonances(x, bands):
    # Superposition of damped, causal band-pass pressure responses.
    f = np.fft.rfftfreq(len(x), 1/SR)
    h = np.zeros(len(f), complex)
    for frequency, q, gain in bands:
        z = 1j * f / frequency
        h += gain * (z / q) / (1 + z / q + z*z)
    return np.fft.irfft(np.fft.rfft(x) * h, n=len(x))


def tube(x):
    # Offset bias produces even harmonics. Smooth compression keeps the impact.
    return np.tanh(x + .14) - math.tanh(.14)


def crosswrap(x, length):
    """Overlap matching crank phases and join on a quiet, low-slope frame."""
    count = len(x) - length
    a = np.sin(np.linspace(0, np.pi/2, count)) ** 2
    if x.ndim == 2:
        a = a[:, None]
    result = x[:length].copy()
    result[:count] = x[length:] * (1-a) + x[:count] * a
    # MP3 hardware may trim its synthesis window differently at a boundary.
    probe = result[:SR//3].reshape(-1, 1 if x.ndim == 1 else x.shape[1])
    cost = np.sum(probe[1:]**2 + 10 * np.diff(probe, axis=0)**2, axis=1)
    return np.roll(result, -int(1 + np.argmin(cost)), axis=0)


def engine(rpm, overrun):
    """Four strokes, eight firings per 720 crank degrees, two unequal banks."""
    pace = rpm / 120
    cycles = round(pace * (3.8 if rpm == 850 else 3.15))
    length = round(SR * cycles / pace)
    n = length + round(SR * max(2, round(.42 * pace)) / pace)
    t = np.arange(n) / SR
    u = np.arange(n) / length
    load = (rpm - 850) / 6150
    # Low-frequency crankshaft wander is periodic across the overlap.
    wander = .011 + .012 * load + (.015 if rpm == 850 else 0)
    phase = u * cycles + wander * (np.sin(TAU * 3*u) + .43*np.sin(TAU * 7*u + .7)
                                  + .25*np.sin(TAU * 12*u + 1.8))
    pulses = np.zeros((2, n))
    order = [1, 5, 4, 2, 6, 3, 7, 8]
    # Bank intervals include 90, 180 and 270 degrees. Unequal runner lengths
    # and slight cylinder pressure differences survive the exhaust crossover.
    runner = np.array([.42, .53, .36, .49, .57, .40, .55, .44])
    pressure = np.array([1.09, .96, 1.02, .93, 1.07, .98, .94, 1.04])
    firings = np.arange(0, int(phase[-1] * 8) + 1)
    times = np.interp(firings / 8, phase, np.arange(n))
    for k, firing in enumerate(times):
        cyl = order[k % 8] - 1
        bank = int(cyl >= 4)
        thermal = 476 + 94 * load
        sample = firing + SR * ((runner[cyl] + bank*.23) / thermal
                                + rng.normal(0, .00004 if rpm > 900 else .00017))
        i, frac = int(sample), sample % 1
        if i + 1 >= n:
            break
        power = pressure[cyl] * rng.normal(1, .14 if overrun else .064)
        if overrun:
            power *= rng.choice([.28, .75, 1, 1.25], p=[.16, .3, .4, .14])
        pulses[bank, i:i+2] += power * np.array([1-frac, frac])
    banks = []
    for b, p in enumerate(pulses):
        # Exhaust valve opening and reflection back through the turbine,
        # headers, centre resonator and rear silencer.
        width = .0017 - .00072 * load + b*.00008
        pulse = (1 - np.exp(-t/.000105)) * np.exp(-t/width)
        pulse -= .48 * delay(pulse, .00175 - .00058*load)
        pulse += .23 * delay(pulse, .0043 + .0003*b)
        raw = unit(np.fft.irfft(np.fft.rfft(p)*np.fft.rfft(pulse), n=n))
        hot = 1 + .105 * load + .025*b
        low = resonances(raw, [(73*hot, 2.2, .9), (108*hot, 2.5, 1),
                               (147*hot, 2.5, .72)])
        mid = resonances(raw, [(216*hot, 2.15, .78), (326*hot, 3.2, .95),
                               (465*hot, 3.25, .74), (570*hot, 3.3, .38)])
        grit = tube((raw + .26 * mid + .24*low) * (.84 + .47*load))
        high = resonances(grit, [(1070*hot, 3.2, .8), (1690*hot, 4.5, .86),
                                 (2570*hot, 3.2, .48), (3160*hot, 4.8, .24)])
        breath = noise(n, 720, 4500) * (.48 + np.minimum(1.7, np.abs(raw)))
        throat = (.43 if overrun else .63) + .30 * load
        rasp = (.065 if overrun else .104) + .096 * load
        body = (.97 - .28*load) * unit(low) + throat * unit(mid)
        body += (.30 if overrun else .405) * raw
        bank = tube(body * (.54 if overrun else .66))
        bank += rasp * (.62 * unit(high) + .27 * breath)
        # Small delayed pipe reflection and combustion-dependent broadband hiss.
        bank += .18 * delay(bank, .0095 + b * .0006) - .12 * delay(bank, .0051)
        banks.append(bank)
    left, right = banks
    # The engine is heard centrally with some separation between tailpipes.
    out = []
    for a, b in ((left, right), (right, left)):
        x = a + .63 * delay(b, .00038) + .09 * delay(b, .015)
        x += noise(n, 170, 1800 + 1150 * load) * (.018 + .021*load)
        x = filtered(tube(.83*x), 35 + 8*load, 5700 if overrun else 7600)
        out.append(x)
    return crosswrap(np.column_stack(out), length)


def outdoor(kind):
    duration = {'wind_loop': 5.8, 'traffic_whoosh': 3.9, 'tire_screech': 3.35}[kind]
    n = round(SR * duration)
    t = t_axis(duration + .65)
    size = len(t)
    gust = np.exp(.095 * noise(size, .34, 1.8) + .042 * noise(size, 2.5, 9))
    if kind == 'wind_loop':
        common = .68*noise(size, 46, 260) + .35*noise(size, 170, 950)
        x = np.column_stack([
            (common + .29*noise(size, 110, 1540) + .097*noise(size, 1200, 6200)) * gust
            for _ in range(2)
        ])
    elif kind == 'traffic_whoosh':
        x = (.87 * noise(size, 52, 235) + .65 * noise(size, 200, 890)
             + .32 * noise(size, 650, 2300) + .115 * noise(size, 2200, 5700)) * gust
        x += .23 * resonances(noise(size, 80, 540), [(127, 5, 2), (238, 6, 2.5), (382, 7, 1)])
    else:
        # Stick-slip bands slide independently. Airborne grit and contact
        # patch chatter interrupt each resonance, especially during lock-up.
        x = .54*noise(size, 165, 1300) + .21*noise(size, 850, 5600)
        chatter = noise(size, 13, 31)
        rub = noise(size, 2, 6.7)
        for f, level in [(522, .25), (793, .48), (1014, .46), (1364, .38), (1925, .18), (2540, .12)]:
            frequency = f * (1 + .041*rub + .038*noise(size, 1.1, 8.2)
                             + .018*chatter + .04*noise(size, 76, 185))
            carrier = np.sin(np.cumsum(frequency * TAU / SR))
            band = unit(resonances(noise(size, 250, 3500), [(f, 13, 1)]))
            envelope = .58 + .38*np.tanh(noise(size, 2.6, 17)*1.2 + .45*chatter)
            x += level * (carrier + .78 * band) * envelope
        x = filtered(tube(.84*x*gust), 125, 7300)
    return crosswrap(x, n)


def transient(kind):
    pop = kind.startswith('exhaust')
    variant = int(kind[-1]) if pop else 0
    t = t_axis([.62, .41, .53, .49][variant])
    x = np.zeros(len(t))

    def blast(start, power, freq, decay, rasp):
        nonlocal x
        u = np.maximum(0, t-start)
        env = (1 - np.exp(-u/.00038)) * np.exp(-u/decay)
        shock = np.sin(TAU * (freq*u + freq*.018*(1-np.exp(-u/.009))))
        crack = noise(len(t), 520, 7500) * np.exp(-u/.014)
        boom = noise(len(t), 65, 495) + .77*shock
        x += power * (boom + rasp * crack) * env

    if pop:
        blast(.008, 1, [0, 101, 77, 116][variant], [.0, .054, .079, .045][variant], 1.4)
        if variant > 1:
            blast(.082 + variant*.016, .61, 102, .041, 1.15)
        if variant == 3:
            blast(.206, .46, 126, .033, 1.74)
        x += .33 * delay(x, .028) + .19 * delay(x, .061) + .08 * delay(x, .119)
    elif kind == 'shift_upshift':
        for i, a in enumerate([.66, .85, 1, .7, .46, .37, .24]):
            blast(.008+i*.012, a, 142-i*7, .032, .69)
        x += noise(len(t), 350, 2800)*.23*np.exp(-((t-.12)/.061)**2)
    else:
        blast(.008, 1.2, 49, .115, .57)
        blast(.048, .67, 87, .063, 1.12)
        blast(.102, .42, 58, .037, .65)
        ring = resonances(noise(len(t), 350, 5600),
                          [(481, 18, 2), (911, 21, 2), (1726, 18, 1.7), (3140, 32, 1.2)])
        x += unit(ring) * .43 * (1-np.exp(-t/.024)) * np.exp(-t/.122)
    x = filtered(tube(x*1.65), 31, 9950)
    return x * np.minimum(1, t/.004) * np.minimum(1, (t[-1]-t)/.04)


def generate(name: str):
    if name in ENGINES:
        return engine(ENGINES[name], name.endswith('_off'))
    if name in LOOPS:
        return outdoor(name)
    return transient(name)


def encode(ffmpeg, path, x):
    x = x - x.mean(axis=0)
    target = .202 if path.stem in ENGINES else .15
    x *= min(target/rms(x), .705/np.max(np.abs(x)))
    channels = 2 if x.ndim == 2 else 1
    subprocess.run([ffmpeg, '-v', 'error', '-y', '-f', 'f32le', '-ac', str(channels),
                    '-ar', str(SR), '-i', 'pipe:0', '-codec:a', 'libmp3lame',
                    '-b:a', '160k', '-write_xing', '1', '-map_metadata', '-1', str(path)],
                   input=x.astype('<f4').tobytes(), check=True)


def verify(ffmpeg, path):
    name = path.stem
    channels = 2 if name in STEREO else 1
    data = subprocess.check_output([ffmpeg, '-v', 'error', '-i', str(path), '-f', 'f32le',
                                    '-ac', str(channels), '-ar', str(SR), 'pipe:1'])
    x = np.frombuffer(data, '<f4').reshape(-1, channels).astype(float)
    peak, level = db(np.max(np.abs(x))), db(rms(x))
    assert path.stat().st_size > 4096 and -32 < level < -7 and -15 < peak < -.5, name
    assert np.max(np.abs(x.mean(axis=0))) < .01, name
    hz = np.fft.rfftfreq(len(x), 1/SR)
    energy = np.sum(np.abs(np.fft.rfft(x, axis=0))**2, axis=1)
    spectrum = [100*energy[(hz >= lo) & (hz < hi)].sum()/energy.sum()
                for lo, hi in [(70, 160), (220, 550), (1100, 3200)]]
    seam = ''
    if name in LOOPS:
        delta = np.max(np.abs(x[-1]-x[0]))
        seam = f'{delta:7.4f}'
        assert delta < max(.03, 3.5*rms(np.diff(x, axis=0))), (name, seam)
    if name in ENGINES:
        assert min(spectrum) > .08, (name, spectrum)
    print(f'{name:21} {path.stat().st_size:7} {len(x)/SR:5.2f} {level:6.1f} {peak:6.1f} '
          + ' '.join(f'{v:6.2f}' for v in spectrum) + f' {seam}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    ffmpeg = find_encoder()
    print(subprocess.check_output([ffmpeg, '-version'], text=True).splitlines()[0])
    OUT.mkdir(parents=True, exist_ok=True)
    names = [*ENGINES, 'exhaust_pop_1', 'exhaust_pop_2', 'exhaust_pop_3', 'shift_upshift',
             'tire_screech', 'wind_loop', 'traffic_whoosh', 'collision_thud']
    print('Decoded MP3 / 160 kbps. Spectrum = energy % at 70–160, 220–550, 1100–3200 Hz.')
    print('Layer                   Bytes   sec    RMS   Peak    Low    Mid   Rasp    Seam')
    for name in names:
        path = OUT / (name + '.mp3')
        if not args.verify:
            encode(ffmpeg, path, generate(name))
        verify(ffmpeg, path)
    print(f'{len(names)} files, {sum((OUT / (n+".mp3")).stat().st_size for n in names)} bytes')


if __name__ == '__main__':
    main()

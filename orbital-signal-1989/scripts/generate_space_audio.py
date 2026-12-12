#!/usr/bin/env python3
"""Rebuild the eight original OS-89 tapes. Requires numpy and FFmpeg with libmp3lame."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import numpy as np

HERE = Path(__file__).resolve().parent
OUTPUT = HERE.parent / 'public' / 'assets' / 'audio'
PLAYWRIGHT = Path.home() / 'Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac'
SR = 44100
TAU = 2 * np.pi
rng = np.random.default_rng(890709)


@contextmanager
def encoder(fetch):
    candidates = [os.environ.get('FFMPEG_BINARY'), PLAYWRIGHT, shutil.which('ffmpeg')]
    try:
        import imageio_ffmpeg
        candidates.append(imageio_ffmpeg.get_ffmpeg_exe())
    except ImportError:
        pass
    for path in candidates:
        if not path or not Path(path).is_file():
            continue
        encoders = subprocess.check_output([path, '-hide_banner', '-encoders'], text=True)
        if 'libmp3lame' in encoders:
            yield path
            return
        print(f'{path} has no MP3 encoder.')
    if not fetch:
        raise SystemExit('Set FFMPEG_BINARY to a full FFmpeg build, or use --fetch-encoder.')
    # Playwright macOS binary is frequently built with only VP8 + PNG. Do not
    # modify Blender Python, install global packages or leave an encoder behind.
    with tempfile.TemporaryDirectory(dir=HERE, prefix='encoding-') as tmp:
        command = [sys.executable, '-m', 'pip', 'install', '--target', tmp,
                   '--no-cache-dir', '--disable-pip-version-check', '--no-deps',
                   '--only-binary=:all:', 'imageio-ffmpeg==0.6.0']
        if sys.platform == 'darwin' and Path('/etc/ssl/cert.pem').exists():
            command += ['--cert', '/etc/ssl/cert.pem']
        subprocess.run(command, check=True, env={**os.environ, 'TMPDIR': tmp})
        path = next((Path(tmp) / 'imageio_ffmpeg/binaries').glob('ffmpeg-*'))
        path.chmod(0o700)
        yield path


def time(seconds):
    return np.arange(round(seconds * SR)) / SR


def oscillator(t, hz, phase=0):
    # Snap to whole cycles. Slow FM and stereo delay are themselves periodic.
    seconds = t.size / SR
    return np.sin(TAU * np.rint(hz * seconds) / seconds * t + phase)


def filtered(t, low, high, order=3):
    f = np.fft.rfftfreq(t.size, 1 / SR)
    source = np.fft.rfft(rng.normal(size=t.size))
    gain = 1 / np.sqrt((1 + (low / np.maximum(f, 1e-4))**(2 * order))
                       * (1 + (f / high)**(2 * order)))
    signal = np.fft.irfft(source * gain, t.size)
    return signal / signal.std()


def stereo(signal, side, width=0.2):
    return np.stack([signal + side * width, signal - side * width], axis=1)


def pad():
    t = time(24)
    tape = np.zeros((len(t), 2))
    # Suspended A minor, slow-moving upper extensions, detuned pulse pairs.
    for i, (hz, amplitude) in enumerate([(55, .72), (82.407, .43), (110, .32),
             (164.814, .28), (220, .13), (261.63, .18), (329.63, .12), (493.88, .076)]):
        breath = .64 + .29 * oscillator(t, (1 + i % 3) / 24, 1.7 * i)
        if i >= 5:
            breath *= (.54 + .46 * oscillator(t, 1 / 24, i * 2.25))**2
        for channel in range(2):
            tone = 0
            for detune in [-1, 1]:
                carrier = hz * (1 + .0013 * detune * (channel + .8))
                vibrato = .29 * oscillator(t, (3 + i % 4) / 24, i + channel)
                for h in range(1, 8):
                    phase = .35 * i + .36 * detune + .18 * channel
                    tone += oscillator(t, carrier * h, (phase + vibrato) * h) * (
                        (1 if h == 1 else .32 * breath) / h**1.55)
            tape[:, channel] += amplitude * breath * tone
    for channel in range(2):
        tape[:, channel] += .018 * filtered(t, 210, 1800)
    return np.tanh(tape * .86)


def rocket():
    t = time(6)
    flutter = 1 + .118 * filtered(t, 4, 11) + .046 * oscillator(t, 14.5)
    rumble = (.58 * filtered(t, 32, 106) + .18 * filtered(t, 85, 340)
              + .078 * filtered(t, 240, 1180) + .17 * oscillator(t, 47.5))
    return np.tanh(stereo(rumble * flutter, filtered(t, 60, 1000), .125) * .86)


def rcs():
    t = time(3)
    jet = .69 * filtered(t, 1150, 6500) + .51 * filtered(t, 530, 1700)
    jet += .11 * oscillator(t, 2134, .72 * filtered(t, 3, 18))
    return stereo(jet * (.93 + .065 * filtered(t, 8, 42)), filtered(t, 2200, 8500), .36)


def resonance():
    t = time(2.4)
    sweep = oscillator(t, 7 / 2.4)
    flux = .51 + .49 * oscillator(t, 14 / 2.4, .76 * sweep)
    field = (.42 * oscillator(t, 84, sweep) + .23 * oscillator(t, 168, sweep * .3)
             + .19 * oscillator(t, 336, sweep * 3.2) + .08 * oscillator(t, 672, 2 * flux))
    return stereo(field * (.6 + flux * .4), oscillator(t, 339, sweep * 2), .085)


def strike(t, start, hz, length, attack=.007, partials=(1, .19, .074), bend=0):
    u = np.maximum(0, t - start)
    env = (1 - np.exp(-u / attack)) * np.exp(-u / length)
    phase = TAU * (u * hz + bend * (1 - np.exp(-u * 22)))
    return env * sum(g * np.sin((i + 1) * phase) for i, g in enumerate(partials))


def one_shot(name):
    if name == 'radio_beacon':
        t = time(1.7)
        s = sum(strike(t, a, f, d, .004, (1, .3, .10), .22) for a, f, d in
                [(0, 987.77, .07), (.143, 1318.5, .076), (.363, 659.26, .26)])
        s += filtered(t, 900, 3200) * np.exp(-t * 3.1) * .061
    elif name == 'capture_chime':
        t = time(2.25)
        s = sum(strike(t, .116 * i, f, .31 + .024 * i, bend=.11)
                for i, f in enumerate([523.25, 659.26, 783.99, 1046.5]))
    elif name == 'hull_clang':
        t = time(1.8)
        s = .83 * filtered(t, 44, 210) * np.exp(-t * 14)
        s += .45 * filtered(t, 650, 5700) * np.exp(-t * 75)
        for i, f in enumerate([71, 143, 259.7, 479, 724, 1168, 1363, 2350]):
            s += strike(t, 0, f, .30 - i * .028, .001, (1, .13), 1) * .84 / (1 + .41 * i)
    else:
        t = time(5.7)
        s = np.zeros_like(t)
        for i, f in enumerate([65.406, 130.813, 196, 261.626, 329.63, 392, 493.88, 587.33]):
            s += strike(t, .128 * i, f, 1.16, .14, (1, .27, .1, .065, .03))
            s += strike(t, .128 * i, f * 1.0042, .85, .037) * .6
        s += .52 * strike(t, 1.25, 1046.5, .91, .009)
    output = stereo(s, s * 0)
    for index, delay in enumerate([.037, .073, .116, .187, .313, .418, .617]):
        offset = round(delay * SR)
        output[offset:, index % 2] += s[:-offset] * .26 * .78**index
    return output * (np.clip(t / .002, 0, 1) * np.clip((t[-1] - t) / .28, 0, 1))[:, None]


def generate(ffmpeg):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    loops = dict(space_drone=pad, main_thruster=rocket, rcs_hiss=rcs, tractor_lock=resonance)
    for name in [*loops, 'radio_beacon', 'capture_chime', 'hull_clang', 'dock_complete']:
        samples = loops[name]() if name in loops else one_shot(name)
        samples = samples - samples.mean(axis=0) if name in loops else samples
        samples = samples * (.80 / np.max(np.abs(samples)))
        file = OUTPUT / (name + '.mp3')
        subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y',
                        '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', 'pipe:0',
                        '-map_metadata', '-1', '-codec:a', 'libmp3lame', '-b:a', '160k',
                        '-write_xing', '1', '-metadata', 'title=' + name, file],
                       input=samples.astype('<f4').tobytes(), check=True)
        pcm = subprocess.check_output([ffmpeg, '-loglevel', 'error', '-i', file,
                                      '-f', 'f32le', '-ac', '2', '-ar', str(SR), 'pipe:1'])
        result = np.frombuffer(pcm, '<f4').reshape(-1, 2)
        assert len(result) == len(samples), (name, len(result), len(samples))
        peak = np.max(np.abs(result))
        rms = np.sqrt(np.mean(result**2))
        assert .015 < rms < .55 and .15 < peak < 1.01, (name, rms, peak)
        print(f'{name:18} {len(result)/SR:5.2f}s  {file.stat().st_size:6}B  '
              f'peak {peak:.3f}  rms {rms:.3f}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch-encoder', action='store_true',
                        help='Use an isolated imageio FFmpeg wheel if the installed FFmpeg lacks MP3.')
    with encoder(parser.parse_args().fetch_encoder) as binary:
        generate(binary)

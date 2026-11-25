"""Shared helpers for the tests: paths, and small WAV files."""
import math
import os
import shutil
import struct
import sys
import tempfile
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
SCRIPTS = os.path.join(os.path.dirname(HERE), "scripts")
sys.path.insert(0, SCRIPTS)


def write_wav(path, seconds, freq=440.0, rate=48000, channels=2):
    """Write a 16-bit sine WAV file."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    frames = int(seconds * rate)
    with wave.open(path, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        data = bytearray()
        for i in range(frames):
            v = int(8000 * math.sin(2 * math.pi * freq * i / rate))
            data += struct.pack("<h", v) * channels
        w.writeframes(bytes(data))


def workdir():
    """Return a new temporary folder with the fixtures and media/ WAV files."""
    d = tempfile.mkdtemp(prefix="reaper-render-test-")
    for name in os.listdir(FIXTURES):
        shutil.copy(os.path.join(FIXTURES, name), d)
    write_wav(os.path.join(d, "media", "tone.wav"), 1.5, 440)
    write_wav(os.path.join(d, "media", "click.wav"), 0.1, 1000)
    return d


def write_float_wav(path, seconds, rate=48000, channels=2):
    """Write a 32-bit float WAV file (WAVE_FORMAT_IEEE_FLOAT, tag 3).

    The wave module cannot open this format.
    """
    frames = int(seconds * rate)
    align = 4 * channels
    fmt = struct.pack("<HHIIHH", 3, channels, rate, rate * align, align, 32)
    data = bytes(frames * align)
    body = (b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt
            + b"LIST" + struct.pack("<I", 3) + b"abc\0"
            + b"data" + struct.pack("<I", len(data)) + data)
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", len(body)) + body)


def fake_reaper(folder, body):
    """Write a shell script that acts as REAPER, and return its path.

    In body, $project is the .rpp file to render. The script copies that
    file to seen.rpp in folder before it runs body.
    """
    path = os.path.join(folder, "fake-reaper")
    seen = os.path.join(folder, "seen.rpp")
    with open(path, "w") as f:
        f.write('#!/bin/sh\nfor a; do project=$a; done\n'
                f'cp "$project" "{seen}"\n{body}\n')
    os.chmod(path, 0o755)
    return path

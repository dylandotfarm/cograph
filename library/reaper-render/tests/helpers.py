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

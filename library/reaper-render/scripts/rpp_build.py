"""Write a REAPER project (.rpp) from a JSON spec.

Usage: python rpp_build.py spec.json out.rpp

The spec (all keys are optional, except "file" in an item):
{
  "tempo": 120, "time_signature": [4, 4], "sample_rate": 48000,
  "render": {"file": "renders/mix.wav", "bits": 24, "channels": 2,
             "bounds": "project", "start": 0, "end": 0},
  "markers": [{"position": 0, "name": "Intro"}],
  "regions": [{"start": 4, "end": 8, "name": "Hit"}],
  "tracks": [{"name": "Music", "volume": 1.0, "pan": 0.0, "mute": false,
              "items": [{"file": "audio/music.wav", "position": 0,
                         "length": 6.0, "offset": 0, "volume": 1.0,
                         "fade_in": 0, "fade_out": 0.5}]}]
}

A volume is a linear gain (1.0 = 0 dB, 0.5 = about -6 dB). A pan is -1 (left)
to 1 (right). Times are in seconds. The script reads the length of a WAV item
when the spec gives no "length". A relative audio path is relative to the
folder of out.rpp, because REAPER resolves it from there.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rpp  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("spec", help="the JSON spec")
    ap.add_argument("out", help="the .rpp file to write")
    args = ap.parse_args(argv)
    with open(args.spec, encoding="utf-8") as f:
        spec = json.load(f)
    base = os.path.dirname(os.path.abspath(args.out))
    try:
        text = rpp.serialize(rpp.build(spec, base))
    except (ValueError, KeyError, OSError) as e:
        ap.exit(1, f"rpp_build: {e}\n")
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(text)
    print(args.out)


if __name__ == "__main__":
    main()

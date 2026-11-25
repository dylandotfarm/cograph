"""Convert between SMPTE timecode text and frame counts.

The scripts of this skill share this module. It knows non-drop timecode
at any integer rate, and drop-frame timecode at 30 and 60 (29.97 and 59.94).
"""
from fractions import Fraction
import re

_TC = re.compile(r"^(\d{1,2})[:;.](\d{2})[:;.](\d{2})([:;.,])(\d{2,3})$")


def parse_rate(value):
    """Return the edit rate as a Fraction. Accept 25, "25", "24000/1001" or 23.976."""
    if isinstance(value, Fraction):
        return value
    text = str(value).strip()
    if "/" in text:
        num, den = text.split("/", 1)
        return Fraction(int(num), int(den))
    rate = Fraction(text)
    known = {Fraction("23.976"): Fraction(24000, 1001), Fraction("23.98"): Fraction(24000, 1001),
             Fraction("29.97"): Fraction(30000, 1001), Fraction("59.94"): Fraction(60000, 1001),
             Fraction("47.952"): Fraction(48000, 1001)}
    return known.get(rate, rate)


def tc_base(rate):
    """Return the integer frame count of one timecode second for an edit rate."""
    return int(round(float(parse_rate(rate))))


def is_drop(tc):
    """Return True when the text uses the drop-frame separator ';' or ','."""
    return ";" in tc or "," in tc


def to_frames(tc, fps, drop=False):
    """Return the frame count of a timecode text. fps is the integer timecode base."""
    m = _TC.match(tc.strip())
    if not m:
        raise ValueError(f"not a timecode: {tc!r}")
    h, mi, s, _, f = (int(g) if g.isdigit() else g for g in m.groups())
    if f >= fps or mi > 59 or s > 59:
        raise ValueError(f"timecode out of range for {fps} fps: {tc!r}")
    total = ((h * 60 + mi) * 60 + s) * fps + f
    if drop:
        dropped = _drop_count(fps)
        if s == 0 and mi % 10 != 0 and f < dropped:
            raise ValueError(f"drop-frame timecode {tc!r} does not exist: "
                             f"each minute that is not a tenth minute starts at frame {dropped:02d}")
        minutes = h * 60 + mi
        total -= dropped * (minutes - minutes // 10)
    return total


def to_tc(frames, fps, drop=False):
    """Return the timecode text of a frame count. Drop frame uses ';' before the frames."""
    if frames < 0:
        raise ValueError(f"negative frame count: {frames}")
    sep = ":"
    if drop:
        sep = ";"
        dropped = _drop_count(fps)
        per_10min = fps * 600 - dropped * 9
        tens, rest = divmod(frames, per_10min)
        if rest > dropped:
            frames += dropped * 9 * tens + dropped * ((rest - dropped) // (fps * 60 - dropped))
        else:
            frames += dropped * 9 * tens
    f = frames % fps
    s = frames // fps % 60
    mi = frames // (fps * 60) % 60
    h = frames // (fps * 3600) % 24
    return f"{h:02d}:{mi:02d}:{s:02d}{sep}{f:02d}"


def _drop_count(fps):
    if fps not in (30, 60):
        raise ValueError(f"drop frame needs a 30 or 60 timecode base, not {fps}")
    return fps // 15

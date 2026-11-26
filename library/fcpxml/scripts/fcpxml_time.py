"""Rational time for FCPXML.

FCPXML writes each time as a number of seconds with the suffix "s".
The number is an integer ("3600s") or a fraction ("1001/30000s").
Each time must be a whole number of frames of the timeline that holds it.
This module converts between frames, timecode and these time strings.
"""

from fractions import Fraction

# The NTSC rates. A float such as 29.97 maps to the exact fraction.
NTSC_RATES = (
    Fraction(24000, 1001),
    Fraction(30000, 1001),
    Fraction(48000, 1001),
    Fraction(60000, 1001),
    Fraction(120000, 1001),
)


def parse_rate(value: object) -> Fraction:
    """Return the frame rate as an exact fraction of frames per second.

    The value can be an int (25), a float (29.97) or a string ("30000/1001", "23.976").
    """
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError(f"the frame rate {value!r} is not a number")
    if isinstance(value, str) and "/" in value:
        rate = Fraction(value.strip())
    else:
        number = float(value)
        rate = next((r for r in NTSC_RATES if abs(float(r) - number) < 0.005), None)
        if rate is None:
            if number != int(number):
                raise ValueError(f"the frame rate {value!r} is not an integer or an NTSC rate")
            rate = Fraction(int(number))
    if rate <= 0:
        raise ValueError(f"the frame rate {value!r} is not more than zero")
    return rate


def _base(rate: Fraction) -> tuple[int, int]:
    """Return (seconds numerator per frame, denominator) in the FCP style."""
    if rate.denominator == 1001:
        return 1001, rate.numerator
    if rate.denominator == 1:
        return 100, rate.numerator * 100
    frame = 1 / rate
    return frame.numerator, frame.denominator


def format_frame_duration(rate: Fraction) -> str:
    """Return the frameDuration attribute for a rate, for example "1001/30000s"."""
    num, den = _base(rate)
    return f"{num}/{den}s"


def format_time(frames: int, rate: Fraction) -> str:
    """Return the time string for a whole number of frames at a rate."""
    seconds = Fraction(frames) / rate
    if seconds.denominator == 1:
        return f"{seconds.numerator}s"
    num, den = _base(rate)
    return f"{frames * num}/{den}s"


def parse_time(text: str | None) -> Fraction:
    """Return the seconds of a time string ("0s", "3600s", "1001/30000s")."""
    if text is None or text == "":
        return Fraction(0)
    value = text.strip()
    if value.endswith("s"):
        value = value[:-1]
    try:
        return Fraction(value)
    except (ValueError, ZeroDivisionError) as err:
        raise ValueError(f"the time {text!r} is not a rational time") from err


def on_grid(seconds: Fraction, rate: Fraction) -> bool:
    """Return True when the time is a whole number of frames at the rate."""
    return (seconds * rate).denominator == 1


def to_frames(seconds: Fraction, rate: Fraction) -> Fraction:
    """Return the frames for a time. The result is not whole when the time is off the grid."""
    return seconds * rate


def is_drop_rate(rate: Fraction) -> bool:
    """Return True for 29.97 and 59.94, the rates that can use drop-frame timecode."""
    return rate in (Fraction(30000, 1001), Fraction(60000, 1001))


def timecode_to_frames(tc: str, rate: Fraction) -> int:
    """Return the frame count of a timecode.

    "HH:MM:SS:FF" is non-drop-frame. A ";" before the frames ("HH:MM:SS;FF") is drop-frame.
    """
    drop = ";" in tc
    parts = tc.replace(";", ":").split(":")
    if len(parts) != 4 or not all(p.isdigit() for p in parts):
        raise ValueError(f"the timecode {tc!r} is not HH:MM:SS:FF")
    hours, minutes, secs, frames = (int(p) for p in parts)
    base = round(rate)
    if frames >= base or secs >= 60 or minutes >= 60:
        raise ValueError(f"the timecode {tc!r} is not correct at {float(rate):g} fps")
    total = ((hours * 60 + minutes) * 60 + secs) * base + frames
    if drop:
        if not is_drop_rate(rate):
            raise ValueError(f"drop-frame timecode {tc!r} needs 29.97 or 59.94 fps")
        dropped = 2 * base // 30
        if secs == 0 and frames < dropped and minutes % 10 != 0:
            raise ValueError(f"the drop-frame timecode {tc!r} does not exist; drop-frame skips it")
        all_minutes = hours * 60 + minutes
        total -= dropped * (all_minutes - all_minutes // 10)
    return total


def resource_rate(resources: dict, ref: str | None, fallback: Fraction) -> Fraction:
    """Return the frame rate of a format, or of the format of an asset.

    resources maps each resource id to its element. The function returns fallback
    when the ref is not a format or an asset, or when the format has no frameDuration.
    """
    res = resources.get(ref) if ref else None
    if res is not None and res.tag == "asset":
        res = resources.get(res.get("format"))
    if res is None or res.tag != "format" or not res.get("frameDuration"):
        return fallback
    return 1 / parse_time(res.get("frameDuration"))


def frames_to_timecode(frames: int, rate: Fraction, drop: bool = False) -> str:
    """Return the timecode of a frame count. Drop-frame uses ";" before the frames."""
    base = round(rate)
    sep = ":"
    if drop and is_drop_rate(rate):
        sep = ";"
        dropped = 2 * base // 30
        per_ten = base * 600 - dropped * 9
        per_minute = base * 60 - dropped
        tens, rest = divmod(frames, per_ten)
        frames += dropped * 9 * tens
        if rest > dropped:
            frames += dropped * ((rest - dropped) // per_minute)
    secs, ff = divmod(frames, base)
    mins, ss = divmod(secs, 60)
    hh, mm = divmod(mins, 60)
    return f"{hh:02d}:{mm:02d}:{ss:02d}{sep}{ff:02d}"

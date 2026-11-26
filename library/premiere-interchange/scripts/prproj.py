"""Read a Premiere Pro project (.prproj): the sequences and the media paths.

A .prproj file is XML in gzip. Adobe does not document the XML, and it changes
between versions, so this script only reads it. Never write a .prproj file:
Premiere can refuse it or lose work. To change a sequence, export it from
Premiere as FCP7 XML or OTIO.
"""
import gzip
import xml.etree.ElementTree as ET

SUFFIX = ".prproj"


def load(path):
    with gzip.open(path, "rb") as f:
        return ET.parse(f)


def child_text(el, tag):
    c = el.find(tag)
    return c.text.strip() if c is not None and c.text else ""


def info(tree, seq_name=None):
    root = tree.getroot()
    project = root.find("Project")
    seqs = sorted({child_text(s, "Name") for s in root.iter("Sequence") if child_text(s, "Name")})
    paths = set()
    for m in root.iter("Media"):
        for tag in ("ActualMediaFilePath", "FilePath"):
            if child_text(m, tag):
                paths.add(child_text(m, tag))
                break
    return [{"version": root.get("Version") or (project.get("Version") if project is not None else None),
             "sequences": seqs, "media": sorted(paths)}]

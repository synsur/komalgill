#!/usr/bin/env python3
"""One-time asset prep for Edition 02 (not part of the zero-dependency build).

Subsets Routed Gothic (Darren Embry, SIL OFL 1.1) to the Latin range the site sets, and renames the
result. The OFL reserves the name "Routed Gothic" for the Original Version, and a subset is a Modified
Version, so the subset ships as "Assembly Draft" with the copyright notice and licence reference kept in
its name table and the full licence beside it (src/fonts/OFL.txt).

    python3 editions/02/tools/subset-font.py        (needs: pip install fonttools brotli)

build.mjs then only copies the result, and checks every character the site sets against its cmap.
"""
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "font-src", "routed-gothic.woff2")
OUT = os.path.join(HERE, "..", "src", "fonts", "assembly-draft.woff2")

FAMILY = "Assembly Draft"
PS_NAME = "AssemblyDraft-Regular"
VERSION = "Version 1.000; subset of Routed Gothic 001.000"

UNICODES = (
    list(range(0x0020, 0x007F))      # Basic Latin
    + list(range(0x00A0, 0x0100))    # Latin-1 Supplement
    + list(range(0x2010, 0x2015))    # hyphens and dashes
    + [0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E]
    + [0x2022, 0x2032, 0x2033]       # bullet, prime, double prime
    + list(range(0x2190, 0x2194))    # arrows
    + [0x2212]                       # minus
)

COPYRIGHT = (
    "Copyright (c) 2017, Darren Embry (http://webonastick.com/), with Reserved Font Name Routed Gothic. "
    "Assembly Draft is a Modified Version (a Latin subset) of Routed Gothic and does not use the Reserved Font Name."
)
LICENSE = (
    "This Font Software is licensed under the SIL Open Font License, Version 1.1. "
    "This license is distributed with the font as OFL.txt and is also available with a FAQ at: "
    "https://openfontlicense.org"
)
LICENSE_URL = "https://openfontlicense.org"
DESCRIPTION = (
    "Assembly Draft is a Latin subset of Routed Gothic by Darren Embry, renamed as the SIL Open Font "
    "License requires of Modified Versions. Original: https://webonastick.com/fonts/routed-gothic/"
)


def main():
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.legacy_kern = True          # the family kerns through a TrueType 'kern' table: keep it
    options.hinting = False
    options.notdef_outline = True
    options.glyph_names = False
    options.name_IDs = ["*"]
    options.name_legacy = False
    options.name_languages = [0x0409]
    options.drop_tables += ["FFTM"]

    font = TTFont(SRC)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=UNICODES)
    subsetter.subset(font)

    name = font["name"]
    name.names = [n for n in name.names if n.platformID == 3]
    for name_id, text in (
        (0, COPYRIGHT),
        (1, FAMILY),
        (2, "Regular"),
        (3, PS_NAME + ";1.000"),
        (4, FAMILY),
        (5, VERSION),
        (6, PS_NAME),
        (10, DESCRIPTION),
        (13, LICENSE),
        (14, LICENSE_URL),
    ):
        name.setName(text, name_id, 3, 1, 0x0409)

    font.flavor = "woff2"
    font.save(OUT)

    check = TTFont(OUT)
    cmap = check.getBestCmap()
    missing = [hex(u) for u in UNICODES if u not in cmap]
    pairs = sum(len(k.kernTable) for k in check["kern"].kernTables) if "kern" in check else 0
    print(f"{os.path.relpath(OUT)}: {os.path.getsize(OUT)} bytes, {check['maxp'].numGlyphs} glyphs, "
          f"{len(cmap)} code points, {pairs} kern pairs")
    if missing:
        print("not in the source font (will fall back):", " ".join(missing))
    family = check["name"].getDebugName(1)
    if "Routed Gothic" in family:
        sys.exit("refusing: a Modified Version must not use the Reserved Font Name")


if __name__ == "__main__":
    main()

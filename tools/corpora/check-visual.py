#!/usr/bin/env python3

import json
import re
import sys
from filecmp import cmp
from pathlib import Path


class Checkpoints:
    def __init__(self, path):
        self.path = path
        self.rows = {}
        for line in (path / "visual.jsonl").read_text().splitlines():
            row = json.loads(line)
            name = row["checkpoint"]
            if name in self.rows:
                raise ValueError(f"duplicate checkpoint {name}")
            self.rows[name] = row

    def image(self, name):
        png = self.path / f"{name}.png"
        with png.open("rb") as image:
            header = image.read(24)
            extent = [int.from_bytes(header[n:n + 4], "big") for n in (16, 20)]
            if header[:8] != b"\x89PNG\r\n\x1a\n" or extent != self.rows[name]["extent"]:
                raise ValueError(f"{png} does not match the observed extent")
            image.seek(-12, 2)
            if image.read() != b"\x00\x00\x00\x00IEND\xaeB`\x82":
                raise ValueError(f"{png} is incomplete")
        return png


def configs(root, *arms):
    reference = None
    for arm in arms:
        width, height, scale = map(int, re.fullmatch(r"(\d+)x(\d+)s(\d+)", arm).groups())
        run = Checkpoints(root / arm)
        row = run.rows["dungeon"]
        image = run.image("dungeon")
        if row["viewport"] != [width, height]:
            yield f"{arm}: resolved viewport {row['viewport']}, expected {[width, height]}"
        if row["transform"]["scale"] != scale:
            yield f"{arm}: applied dungeon scale {row['transform']['scale']}, expected {scale}"
        if row["extent"] != row["viewport"]:
            yield f"{arm}: dungeon capture is not the full composed viewport"

        map_row = run.rows["dungeon-map"]
        if (row["mapOrigin"], row["mapExtent"]) != (map_row["origin"], map_row["extent"]):
            yield f"{arm}: dungeon geometry does not match the map readback"
        if row["keys"] != map_row["keys"]:
            yield f"{arm}: dungeon composition did not present at the map's replay input"

        if reference is None:
            reference = row, image
        else:
            base, base_image = reference
            if row["keys"] != base["keys"]:
                yield f"{arm}: dungeon checkpoints occur at different replay inputs"
            if row["seed"] != base["seed"]:
                yield f"{arm}: effective visual seed changed from {arms[0]}"
            if (
                row["viewport"] == base["viewport"]
                and row["transform"]["scale"] != base["transform"]["scale"]
                and row["tiles"] == base["tiles"]
            ):
                yield f"{arm}: tile grid unchanged from {arms[0]} at a different scale"
            if cmp(base_image, image, shallow=False):
                yield f"{arm}: composed dungeon pixels unchanged from {arms[0]}"


def seeds(root, runs, *checkpoints):
    reference = None
    for arm in range(1, int(runs) + 1):
        run = Checkpoints(root / str(arm))
        seed = 1000 + arm
        for name in checkpoints:
            row = run.rows[name]
            if row["seed"] != seed:
                yield f"seed {seed}: {name} used effective seed {row['seed']}"
            if row["vrng"] <= 0:
                yield f"seed {seed}: no visual RNG draws by {name}"
            if name == "rain-map" and row["vrng"] <= run.rows["dungeon-map"]["vrng"]:
                yield f"seed {seed}: visual RNG did not advance between dungeon entry and rain"
            image = run.image(name)
            if reference is not None:
                base = reference.rows[name]
                if (row["keys"], row["origin"], row["extent"]) != (
                    base["keys"], base["origin"], base["extent"]
                ):
                    yield f"seed {seed}: {name} does not match the reference checkpoint geometry/input"
                elif cmp(reference.image(name), image, shallow=False):
                    yield f"seed {seed}: {name} pixels unchanged from seed 1001"
        if reference is None:
            reference = run


if __name__ == "__main__":
    check = {"configs": configs, "seeds": seeds}[sys.argv[1]]
    failed = False
    try:
        for error in check(Path(sys.argv[2]), *sys.argv[3:]):
            print(f"  FAIL visual checkpoint: {error}")
            failed = True
    except (OSError, ValueError, KeyError) as error:
        print(f"  FAIL visual checkpoint: {error}")
        failed = True
    sys.exit(int(failed))

#!/usr/bin/env python3
"""Inventory the SDL evidence from a completed Ninja/Emscripten browser link."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tarfile


TARGET = "Main/ivan.html"
STEM = "ivan-browser"
SDL_SYMBOL = re.compile(r"SDL_\w+", re.ASCII)
SDL_PORT = re.compile(r"sdl(?:[23])?(?:[_.-][\w.-]+)?", re.I)
PAIR = re.compile(r"(.+):\((.+)\)")
DEP_ROW = re.compile(r"(.+): #deps \d+, deps mtime \d+ \(VALID\)")
CATEGORY = {
    "Display": ("CreateRenderer", "CreateTexture", "CreateWindow", "DestroyRenderer",
                "DestroyTexture", "DestroyWindow", "GetWindow", "LockTexture",
                "Render", "SetWindow", "ShowCursor", "ShowWindow", "UnlockTexture",
                "UpdateTexture"),
    "Timing": ("Delay", "GetTicks", "GetPerformance", "AddTimer", "RemoveTimer"),
    "Input/controllers": ("Event", "PollEvent", "WaitEvent", "PushEvent", "PumpEvents",
                          "PeepEvents", "FlushEvent", "HasEvent", "GameController",
                          "Joystick", "GetKeyboard", "GetMouse", "GetGlobalMouse"),
    "Surfaces": ("AllocFormat", "FreeFormat", "CreateRGBSurface", "FreeSurface", "LoadBMP",
                 "Blit", "UpperBlit", "LowerBlit", "MapRGB", "GetRGB", "SetColorKey",
                 "LockSurface", "UnlockSurface", "ConvertSurface", "FillRect"),
    "Other": (),
}
ALIASES = {
    "SDL_LoadBMP_RW": ("SDL_LoadBMP",),
    "SDL_RWFromFile": ("SDL_LoadBMP", "SDL_SaveBMP"),
    "SDL_SaveBMP_RW": ("SDL_SaveBMP",),
    "SDL_UpperBlit": ("SDL_BlitSurface",),
    "SDL_UpperBlitScaled": ("SDL_BlitScaled",),
}


class AuditError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise AuditError(message)


def run(*args, data=None):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    require(result.returncode == 0,
            f"{args[0]} exited {result.returncode}: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout.decode(errors="replace")


def cache_entries(text):
    return dict(re.findall(r"^([^/#:\n][^:\n]*):[^=\n]+=(.*)$", text, re.M))


def ninja_inputs(text):
    before, marker, _ = text.partition("\n  outputs:")
    require(marker and "\n  input: " in before, "unrecognized Ninja query output")
    return [Path(line.strip().removeprefix("| ")) for line in before.splitlines()[2:]
            if line.startswith("    ") and not line.lstrip().startswith("||")]


def dependencies(text, objects):
    by_object = {}
    current = None
    for line in text.splitlines():
        if line.startswith("    ") and current is not None:
            by_object[current].add(Path(line.strip()))
        elif not line.startswith(" "):
            row = DEP_ROW.fullmatch(line)
            current = Path(row[1]) if row else None
            if current is not None:
                by_object[current] = set()
    missing = objects - {obj for obj, paths in by_object.items() if paths}
    require(not missing, f"missing or stale Ninja header dependencies: {', '.join(map(str, sorted(missing)))}")
    return by_object


def undefined_symbols(text):
    for line in text.splitlines():
        owner, sep, fields = line.rpartition(": ")
        fields = fields.split()
        require(sep and len(fields) >= 2 and fields[1] in {"U", "w", "v"},
                f"unrecognized llvm-nm undefined-symbol row: {line}")
        if SDL_SYMBOL.fullmatch(fields[0]):
            yield owner, fields[0]


def port_archive(owner):
    archive = owner.rsplit("(", 1)[0] if owner.endswith(")") else owner
    name = Path(archive).name
    if name.endswith((".a", ".so", ".bc", ".o")) and SDL_PORT.fullmatch(Path(name).stem.removeprefix("lib")):
        return archive
    return None


def extraction_edges(text):
    header, _, body = text.partition("\n")
    require(header == "reference\textracted\tsymbol", "unrecognized wasm-ld --why-extract header")
    for line in body.splitlines():
        fields = line.split("\t")
        require(len(fields) == 3 and all(fields), f"unrecognized wasm-ld extraction row: {line}")
        yield tuple(fields)


def link_map(text):
    lines = iter(text.splitlines())
    require(next(lines, "").split() == ["Addr", "Off", "Size", "Out", "In", "Symbol"],
            "unrecognized wasm-ld map header")
    section = None
    rows = []
    for line in lines:
        fields = line.split(maxsplit=3)
        if len(fields) != 4:
            continue
        addr, _, _, tail = fields
        if addr == "-" and re.fullmatch(r"[A-Z][A-Z0-9_]*(?:\(.+\))?", tail) and not PAIR.fullmatch(tail):
            section = tail
        elif row := PAIR.fullmatch(tail):
            rows.append((section, row[1], row[2]))
    require(any(section == "CODE" for section, _, _ in rows), "wasm-ld map has no recognizable CODE rows")
    return rows


def flags(command):
    tokens = shlex.split(command)
    found = set()
    for index, token in enumerate(tokens):
        if token in {"-s", "--use-port", "--use-precompiled-port"}:
            value = tokens[index + 1] if index + 1 < len(tokens) else ""
            if token == "-s" and re.fullmatch(r"USE_SDL(?:_[A-Z0-9_]+)?(?:=.*)?", value):
                found.add(f"{token} {value}")
            elif token != "-s" and SDL_PORT.fullmatch(Path(value.split(":", 1)[0]).stem):
                found.add(f"{token} {value}")
        elif re.fullmatch(r"-sUSE_SDL(?:_[A-Z0-9_]+)?(?:=.*)?", token):
            found.add(token)
        elif token.startswith(("--use-port=", "--use-precompiled-port=")):
            value = token.split("=", 1)[1].split(":", 1)[0]
            if SDL_PORT.fullmatch(Path(value).stem):
                found.add(token)
    return found


def is_sdl_header(path):
    return (any(part.lower() in {"sdl", "sdl2", "sdl3"} for part in path.parts[:-1])
            or bool(re.fullmatch(r"SDL(?:_\w+)?\.h", path.name, re.I)))


def category(symbol):
    return next((name for name, prefixes in CATEGORY.items()
                 if symbol.removeprefix("SDL_").startswith(prefixes)), "Other")


def source_sites(symbol, files):
    names = (symbol, *ALIASES.get(symbol, ()))
    call = re.compile(r"\b(" + "|".join(names) + r")\s*(?=\()")
    return [f"{path}:{line_no}" + (f" ({match[1]})" if match[1] != symbol else "")
            for path, contents in sorted(files.items())
            for line_no, line in enumerate(contents, 1)
            for match in call.finditer(line.split("//", 1)[0])]


@dataclass
class Inventory:
    objects: set
    references: dict
    headers: dict
    compile_flags: Counter
    link_flags: set
    archives: set
    map_rows: list
    edges: list
    source: dict
    toolchain: str


def inspect(build, nm):
    cache = cache_entries((build / "CMakeCache.txt").read_text())
    require(all(cache.get(key) == value for key, value in {
        "CMAKE_GENERATOR": "Ninja", "EMSCRIPTEN": "1", "WASM_BROWSER": "ON",
        "WASM_NODERAWFS": "OFF",
    }.items()), "expected a Ninja/Emscripten WASM_BROWSER=ON, WASM_NODERAWFS=OFF build")
    require((build / TARGET).stat().st_size, f"{TARGET} is empty")
    wasm_path = build / "Main/ivan.wasm"
    with wasm_path.open("rb") as wasm:
        require(wasm.read(8) == b"\0asm\x01\0\0\0", "Main/ivan.wasm has no Wasm module header")
    ninja = cache["CMAKE_MAKE_PROGRAM"]
    root = Path(cache["CMAKE_HOME_DIRECTORY"]).resolve()
    commands = json.loads((build / "compile_commands.json").read_text())
    require(commands, "compile_commands.json has no application compile commands")
    driver = Path(shlex.split(commands[0]["command"])[0])
    nm = nm or driver.resolve().parent.parent / "bin/llvm-nm"
    app_inputs = sorted({path for path in ninja_inputs(run(ninja, "-C", build, "-t", "query", TARGET))
                         if not path.is_absolute() and path.suffix in {".o", ".a"}})
    members = {}
    for path in app_inputs:
        if path.suffix == ".a":
            inputs = [obj for obj in ninja_inputs(run(ninja, "-C", build, "-t", "query", path))
                      if obj.suffix == ".o"]
            members[path] = {obj.name: obj for obj in inputs}
            require(inputs and len(members[path]) == len(inputs), f"ambiguous archive members for {path}")
    objects = {path for path in app_inputs if path.suffix == ".o"}
    objects.update(obj for archive in members.values() for obj in archive.values())
    require(objects, "Ninja browser link has no application objects")

    latest_input = max((build / path).stat().st_mtime_ns for path in app_inputs)
    for extension in ("tar", "map", "extract"):
        sidecar = build / f"{STEM}.{extension}"
        require(latest_input <= sidecar.stat().st_mtime_ns <= wasm_path.stat().st_mtime_ns,
                f"{sidecar.name} is not from the current link; rebuild before auditing")

    references = defaultdict(set)
    with tarfile.open(build / f"{STEM}.tar") as repro:
        def read_member(name):
            member = repro.getmember(f"{STEM}/{name}")
            require(member.isfile(), f"link reproduction member is not a file: {name}")
            return repro.extractfile(member).read()

        response = shlex.split(read_member("response.txt").decode())
        require(response[:2] == ["-o", "ivan.wasm"], "link reproduction is not for ivan.wasm")
        toolchain = read_member("version.txt").decode().strip()
        require(toolchain.startswith("LLD "), "link reproduction has no LLD version")
        archives = {port for name in repro.getnames()
                    if name.startswith(f"{STEM}/") and (port := port_archive("/" + name.removeprefix(f"{STEM}/")))}
        for path in app_inputs:
            captured = read_member((build / path).as_posix().lstrip("/"))
            require(captured == (build / path).read_bytes(),
                    f"{path} differs from the linker capture; rebuild before auditing")
            for owner, symbol in undefined_symbols(run(nm, "-A", "-P", "-u", "-", data=captured)):
                if path in members:
                    member = re.fullmatch(r"-\[(.+)\]", owner)
                    require(member and member[1] in members[path],
                            f"cannot map {path} {owner} to a Ninja object")
                    references[symbol].add(members[path][member[1]])
                else:
                    references[symbol].add(path)

    deps = dependencies(run(ninja, "-C", build, "-t", "deps", *sorted(objects)), objects)
    headers = {path: {header for header in deps[path] if is_sdl_header(header)} for path in objects}
    compile_commands = {Path(entry["output"]): entry["command"] for entry in commands}
    use_flags = Counter(flag for path in objects for flag in flags(compile_commands[path]))
    final_command = run(ninja, "-C", build, "-t", "commands", "-s", TARGET)
    require(f"-o {TARGET}" in final_command, "Ninja did not return the browser link command")
    local_files = {}
    source = {}
    for obj in set().union(*references.values()):
        source[obj] = {}
        for path in sorted(deps[obj]):
            absolute = (build / path).resolve()
            if absolute.is_relative_to(root):
                if absolute not in local_files:
                    local_files[absolute] = absolute.read_text(errors="replace").splitlines()
                source[obj][absolute.relative_to(root)] = local_files[absolute]

    return Inventory(objects, references, headers, use_flags, flags(final_command), archives,
                     link_map((build / f"{STEM}.map").read_text()),
                     list(extraction_edges((build / f"{STEM}.extract").read_text())),
                     source, toolchain)


def report(audit):
    code = defaultdict(set)
    for section, owner, symbol in audit.map_rows:
        if section == "CODE" and SDL_SYMBOL.fullmatch(symbol):
            code[symbol].add(owner)
    port_code = [(owner, symbol) for section, owner, symbol in audit.map_rows
                 if section == "CODE" and port_archive(owner)]
    header_paths = set().union(*audit.headers.values())
    yield f"Browser SDL audit ({audit.toolchain})"
    yield f"{len(audit.references)} distinct undefined SDL_* symbols across {len(audit.objects)} application objects."
    yield ""
    yield "Build and linker inputs"
    yield "- App compile SDL flags: " + (", ".join(f"{flag} ({count} objects)"
                                                 for flag, count in sorted(audit.compile_flags.items())) or "none recognized")
    yield "- Browser link SDL flags: " + (", ".join(sorted(audit.link_flags)) or "none recognized")
    yield (f"- SDL header dependencies: {len(header_paths)} paths in "
           f"{sum(bool(paths) for paths in audit.headers.values())} objects")
    for path in sorted(path for path in header_paths if path.name.lower() == "sdl.h"):
        yield f"  {path}"
    yield "- SDL linker inputs (captured, whether extracted or not): " + (", ".join(sorted(audit.archives)) or "none recognized")
    yield ""
    yield "Archive extraction and retained code (wasm-ld, before Emscripten post-link optimization)"
    yield (f"- SDL archive CODE contributions: {len(port_code)} in {len({owner for owner, _ in port_code})} members; "
           f"{len(set(code) & audit.references.keys())} direct names in the CODE map")
    yield f"- Additional SDL_* CODE names from SDL archives: {len({symbol for _, symbol in port_code if SDL_SYMBOL.fullmatch(symbol)} - audit.references.keys())}"
    incoming = [edge for edge in audit.edges if not port_archive(edge[0]) and port_archive(edge[1])]
    internal = [edge for edge in audit.edges if port_archive(edge[0]) and port_archive(edge[1])]
    outgoing = [edge for edge in audit.edges if port_archive(edge[0]) and not port_archive(edge[1])]
    yield f"- Extraction edges: non-SDL → SDL {len(incoming)}; SDL → SDL {len(internal)}; SDL → non-SDL {len(outgoing)}"
    for origin, extracted, name in incoming:
        yield f"  {Path(origin).name} → {Path(extracted).name}: {name}"
    examples = {}
    for origin, extracted, name in outgoing:
        examples.setdefault(Path(extracted.partition("(")[0]).name, (origin, extracted, name))
    for origin, extracted, name in examples.values():
        yield f"  {Path(origin).name} → {Path(extracted).name}: {name} (example)"
    yield ""
    yield "Object references (source line candidates, not proof of compiled or live callsites)"
    for group in CATEGORY:
        symbols = sorted(symbol for symbol in audit.references if category(symbol) == group)
        yield f"{group} ({len(symbols)})"
        for symbol in symbols:
            owners = ", ".join(sorted({Path(owner).name for owner in code[symbol]}))
            yield f"- {symbol}: {owners or 'no named CODE entry'}"
            for obj in sorted(audit.references[symbol]):
                sites = source_sites(symbol, audit.source[obj])
                yield f"  {obj}: {', '.join(sites) or 'no source spelling found'}"
    yield ""
    yield "An object reference, an extracted member, and a retained CODE entry are different evidence."
    yield "An empty report is not proof of SDL absence. See docs/browser-sdl-audit.md."


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="browser CMake build directory")
    parser.add_argument("--llvm-nm", type=Path, help="override the build's Emscripten LLVM nm")
    args = parser.parse_args()
    try:
        print("\n".join(report(inspect(args.build.resolve(), args.llvm_nm))))
    except (AuditError, OSError, ValueError, KeyError, IndexError, tarfile.TarError) as error:
        parser.exit(1, f"audit_sdl: {error}\n")


if __name__ == "__main__":
    main()

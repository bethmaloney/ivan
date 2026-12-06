import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import audit_sdl


class BrowserAuditTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.build = self.root / "build"
        self.build.mkdir()

    def file(self, name, text):
        path = self.build / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text if isinstance(text, bytes) else text.encode())

    def browser(self, sdl):
        setting = "-sUSE_SDL=2" if sdl else ""
        self.file("CMakeCache.txt",
                  "CMAKE_GENERATOR:INTERNAL=Ninja\nEMSCRIPTEN:INTERNAL=1\nWASM_BROWSER:BOOL=ON\n"
                  "WASM_NODERAWFS:BOOL=OFF\nCMAKE_MAKE_PROGRAM:FILEPATH=ninja\n"
                  f"CMAKE_HOME_DIRECTORY:INTERNAL={self.root}\n")
        self.file("Main/ivan.html", "<html></html>")
        self.file("Main/app.o", b"app")
        self.file("FeLib/fe.o", b"fe")
        self.file("FeLib/libFeLib.a", b"app archive")
        self.file("unused.o", b"not a browser link input")
        self.file("compile_commands.json", json.dumps([
            {"output": obj, "command": f"em++ {setting} -c {obj}.cpp"}
            for obj in ("Main/app.o", "FeLib/fe.o", "unused.o")
        ]))
        header = "/sdk/include/SDL2/SDL.h"
        (self.root / "fe.cpp").write_text("SDL_Init(0); SDL_LoadBMP(icon);\n")
        self.file("ivan-browser.map",
                  "Addr Off Size Out In Symbol\n- 8 9 CODE\n- 9 1 Main/app.o:(main)\n"
                  + ("- a 1 /sdk/libSDL2.a(SDL.c.o):(SDL_Init)\n"
                     "- b 1 /sdk/libSDL2.a(SDL.c.o):(SDL_InitSubSystem)\n" if sdl else ""))
        self.file("ivan-browser.extract", "reference\textracted\tsymbol\n"
                  + ("FeLib/libFeLib.a(fe.o)\t/sdk/libSDL2.a(SDL.c.o)\tSDL_Init\n"
                     "/sdk/libSDL2.a(SDL.c.o)\t/sdk/libc.a(utils.o)\tmemcpy\n" if sdl else ""))
        with tarfile.open(self.build / "ivan-browser.tar", "w") as repro:
            files = {
                "response.txt": b"-o ivan.wasm\n",
                "version.txt": b"LLD 24.0.0\n",
                str(self.build / "Main/app.o").lstrip("/"): b"app",
                str(self.build / "FeLib/libFeLib.a").lstrip("/"): b"app archive",
            }
            if sdl:
                files.update({"sdk/libSDL2.a": b"port", "sdk/libSDL2_mixer.a": b"unused port"})
            for name, content in files.items():
                entry = tarfile.TarInfo("ivan-browser/" + name)
                entry.size = len(content)
                repro.addfile(entry, io.BytesIO(content))
        self.file("Main/ivan.wasm", b"\0asm\x01\0\0\0")

        def tool(program, *args, data=None):
            if program == "nm":
                return {
                    b"app": "<stdin>: SDL_Init U 0 0\n" if sdl else "",
                    b"app archive": ("-[fe.o]: SDL_Init U 0 0\n-[fe.o]: SDL_LoadBMP_RW U 0 0\n"
                                     "-[fe.o]: _ZN1X12SDL_GetPixelEv U 0 0\n") if sdl else "",
                }[data]
            if args[3] == "query":
                inputs = ("    Main/app.o\n    | FeLib/libFeLib.a\n    || unused.o"
                          if args[-1] == audit_sdl.TARGET else "    FeLib/fe.o")
                return f"{args[-1]}:\n  input: rule\n{inputs}\n  outputs:\n"
            if args[3] == "deps":
                return ("Main/app.o: #deps 1, deps mtime 1 (VALID)\n    /sdk/include/other.h\n"
                        f"FeLib/fe.o: #deps 2, deps mtime 1 (VALID)\n    {self.root / 'fe.cpp'}\n"
                        + (f"    {header}\n" if sdl else ""))
            if args[3] == "commands":
                return f"em++ {setting} -o {audit_sdl.TARGET}"
            raise AssertionError(args)

        patcher = patch.object(audit_sdl, "run", side_effect=tool)
        patcher.start()
        self.addCleanup(patcher.stop)

    def report(self):
        return "\n".join(audit_sdl.report(audit_sdl.inspect(self.build, "nm")))

    def test_reports_objects_separately_from_port_inputs_extraction_and_code(self):
        self.browser(sdl=True)
        report = self.report()
        self.assertIn("2 distinct undefined SDL_* symbols across 2 application objects", report)
        self.assertIn("SDL_Init: libSDL2.a(SDL.c.o)", report)
        self.assertIn("FeLib/fe.o: fe.cpp:1", report)
        self.assertIn("SDL_LoadBMP_RW: no named CODE entry", report)
        self.assertIn("fe.cpp:1 (SDL_LoadBMP)", report)
        self.assertIn("Additional SDL_* CODE names from SDL archives: 1", report)
        self.assertIn("SDL → non-SDL 1", report)
        self.assertIn("SDL header dependencies: 1 paths in 1 objects", report)
        self.assertIn("/sdk/libSDL2_mixer.a", report)
        self.assertNotIn("_ZN", report)

    def test_valid_empty_evidence_is_reported_without_a_baseline_threshold(self):
        self.browser(sdl=False)
        report = self.report()
        self.assertIn("0 distinct undefined SDL_* symbols across 2 application objects", report)
        self.assertIn("SDL header dependencies: 0 paths in 0 objects", report)
        self.assertIn("SDL linker inputs (captured, whether extracted or not): none recognized", report)
        self.assertIn("not proof of SDL absence", report)

    def test_missing_evidence_fails(self):
        self.browser(sdl=False)
        (self.build / "ivan-browser.extract").unlink()
        with self.assertRaisesRegex(FileNotFoundError, "ivan-browser.extract"):
            self.report()

    def test_nonbrowser_build_is_rejected(self):
        self.browser(sdl=False)
        cache = self.build / "CMakeCache.txt"
        cache.write_text(cache.read_text().replace("WASM_BROWSER:BOOL=ON", "WASM_BROWSER:BOOL=OFF"))
        with self.assertRaisesRegex(audit_sdl.AuditError, "WASM_BROWSER=ON"):
            self.report()

    def test_failed_tool_is_not_an_empty_audit(self):
        result = subprocess.run([sys.executable, audit_sdl.__file__, self.build],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("CMakeCache.txt", result.stderr)
        with self.assertRaisesRegex(audit_sdl.AuditError, "exited 1"):
            audit_sdl.run(sys.executable, "-c", "raise SystemExit(1)")

    def test_unrecognized_map_and_stale_dependencies_fail(self):
        with self.assertRaisesRegex(audit_sdl.AuditError, "no recognizable CODE"):
            audit_sdl.link_map("Addr Off Size Out In Symbol\n")
        with self.assertRaisesRegex(audit_sdl.AuditError, "missing or stale"):
            audit_sdl.dependencies("a.o: #deps 1, deps mtime 1 (STALE)\n    x.h\n", {Path("a.o")})

    def test_recognizes_driver_port_options_not_unrelated_flags(self):
        self.assertEqual(audit_sdl.flags("em++ -s USE_SDL=2 --use-port=sdl2-mt --use-port libpng -DNOSDL"),
                         {"-s USE_SDL=2", "--use-port=sdl2-mt"})


if __name__ == "__main__":
    unittest.main()

"""Build the Oriole Player desktop distribution from this checkout."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
from artifact_store import source_state, resolve, publish, unique_id

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
FILES = [
    "README.md", "THIRD_PARTY_NOTICES.md", "package.json", "index.html",
    "server.mjs", "Start.cmd", "start.ps1", "Start-Organizer.cmd", "start-organizer.ps1",
    "docs/ANDROID.md", "docs/VERSIONS.md", "docs/ARCHITECTURE.md",
    "datasets/index.json", "datasets/example/package.json",
    "datasets/example/README.md", "datasets/example/build_example.py",
    "datasets/example/media/station-day.png", "datasets/example/media/station-evening.png",
    "datasets/example/media/quiet-platform.wav", "datasets/example/media/arrival.wav",
    "scripts/package-dataset.py", "docs/ANIMATION.md", "docs/SCENE_CHAIN_CHECK.md",
]
runtime_extensions = {".js", ".mjs", ".html", ".css", ".json", ".md", ".vert", ".frag"}
runtime_assets = {
    "LICENSE", "lucide-LICENSE", "oriole-icon-32.png", "oriole-icon-192.png",
    "scenepicker-icon-32.png", "scenepicker-icon-192.png",
}
for folder in ("player", "organizer", "format", "schema"):
    for source in sorted((ROOT / folder).rglob("*")):
        if not source.is_file() or source.name.endswith(".test.mjs"):
            continue
        if source.suffix in runtime_extensions or source.name in runtime_assets:
            FILES.append(source.relative_to(ROOT).as_posix())

catalog = json.loads((ROOT / "datasets/index.json").read_text(encoding="utf-8"))
if catalog != {"packages": [{"id": "example", "title": "创作者模板", "uri": "./example/package.json"}]}:
    raise SystemExit("Release catalog must contain only the independently authored example.")

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--web-only", type=Path, metavar="OUTPUT.zip",
                    help="Build only the desktop ZIP at a new path without an Android build.")
args = parser.parse_args()
if args.web_only:
    archive = args.web_only
    if archive.suffix.lower() != ".zip":
        parser.error("--web-only needs an output filename ending in .zip")
    archive.parent.mkdir(parents=True, exist_ok=True)
else:
    snapshot = source_state()
    apk = resolve("android-release")
    output = ROOT / "tmp" / f"web-build-{unique_id()}"
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"OriolePlayer-{VERSION}-web.zip"

with ZipFile(archive, "x", compression=ZIP_DEFLATED, compresslevel=9) as package:
    for name in sorted(set(FILES)):
        path = ROOT / name
        if path.is_symlink() or not path.resolve().is_relative_to(ROOT.resolve()):
            raise SystemExit(f"Unexpected file outside project directory: {name}")
        package.write(path, arcname=f"OriolePlayer/{name}")

if args.web_only:
    print(archive.resolve())
    raise SystemExit(0)

checksums = output / f"OriolePlayer-{VERSION}-SHA256SUMS.txt"
checksums.write_text("".join(
    f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
    for path in (apk, archive)
), encoding="utf-8")
record = publish([archive, checksums], snapshot, f"OriolePlayer-{VERSION}-web.build.json", "web")
print(json.dumps({"version": VERSION, "webFiles": len(set(FILES)), "zip": str(record.parent / archive.name),
                  "zipBytes": archive.stat().st_size, "apk": str(apk), "checksums": str(record.parent / checksums.name),
                  "buildRecord": str(record)}, ensure_ascii=False))

#!/usr/bin/env python3
"""Package the shared Python sources unchanged, with their canonical imports.

ZIP_STORED, fixed metadata and sorted entries make bytes independent of zlib,
platform and source mtimes. No application dependencies are needed to build.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import sys
import zipfile
from pathlib import Path

WEB_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = WEB_ROOT / "python"
OUT = WEB_ROOT / "public/python"
ARCHIVE = "pandrator-core.zip"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build() -> tuple[bytes, bytes]:
    paths = {
        "pandrator/__init__.py",
        "pandrator/logic/__init__.py",
        "pandrator/logic/source_cleaning/__init__.py",
        "pandrator/logic/audiobook_chunking.py",
    }
    for directory in ("pandrator/browser_core", "pandrator/logic/source_cleaning/deterministic"):
        paths.update(p.relative_to(REPO_ROOT).as_posix() for p in (REPO_ROOT / directory).glob("*.py"))
    output = io.BytesIO()
    sources = []
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for name in sorted(paths):
            data = (REPO_ROOT / name).read_bytes()
            data.decode("utf-8")
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
            sources.append({"path": name, "sha256": sha256(data)})
    data = output.getvalue()
    init = (REPO_ROOT / "pandrator/browser_core/__init__.py").read_text(encoding="utf-8")
    version = re.search(r'PACKAGE_CORE_VERSION\s*=\s*"([^"]+)"', init)
    if version is None:
        raise ValueError("PACKAGE_CORE_VERSION missing")
    manifest = {
        "package": "pandrator.browser_core",
        "coreVersion": version[1],
        "files": [{"path": ARCHIVE, "bytes": len(data), "sha256": sha256(data)}],
        "sources": sources,
    }
    return data, (json.dumps(manifest, indent=2) + "\n").encode("utf-8")


def main() -> None:
    data, manifest = build()
    outputs = {ARCHIVE: data, "MANIFEST.json": manifest}
    if "--check" in sys.argv:
        for name, expected in outputs.items():
            target = OUT / name
            if not target.exists() or target.read_bytes() != expected:
                raise ValueError(f"{name} drifted from current sources; run npm run pack-python")
        print("pack-python: check passed (canonical Python archive)")
        return
    OUT.mkdir(parents=True, exist_ok=True)
    # Publish manifest last; each file replacement is atomic.
    for name, content in outputs.items():
        temporary = OUT / (name + f".tmp-{os.getpid()}")
        temporary.write_bytes(content)
        temporary.replace(OUT / name)
    print(f"pack-python: wrote {ARCHIVE} ({len(data)} bytes)")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(f"pack-python: {error}")

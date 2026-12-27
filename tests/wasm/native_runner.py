#!/usr/bin/env python3
"""Run the packaged portable core under native CPython (parity reference).

Prints one compact JSON object: {result, package, forbiddenModules}.
Used by tests/wasm/parity.test.ts and tests/fixtures/record-expected.mjs.

The entry point is pandrator.browser_core — the SAME generated package the
Pyodide worker loads — so this is not a different implementation.
"""

from __future__ import annotations

import json
import os
import sys

DEFAULT_PYTHON_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), os.pardir, os.pardir, "public", "python")
)
BANNED_MODULES = (
    "flask",
    "sqlalchemy",
    "litellm",
    "requests",
    "waitress",
    "werkzeug",
    "pandrator.logic.tts_handler",
    "pandrator.logic.source_cleaning.agent",
    "pandrator.logic.source_cleaning.pipeline",
)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(f"usage: {argv[0]} <fixture.epub>", file=sys.stderr)
        return 2
    python_root = os.environ.get("PANDRATOR_BROWSER_PYTHON", DEFAULT_PYTHON_ROOT)
    sys.path.insert(0, os.path.join(python_root, "pandrator-core.zip"))

    from pandrator.browser_core import api

    with open(argv[1], "rb") as stream:
        data = stream.read()
    result = api.extract_epub(data)
    loaded = sorted(sys.modules)
    forbidden = [
        name for name in loaded
        if any(name == banned or name.startswith(banned + ".") for banned in BANNED_MODULES)
    ]
    payload = {"result": result, "package": api.package_info(), "forbiddenModules": forbidden}
    json.dump(payload, sys.stdout, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

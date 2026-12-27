#!/usr/bin/env python3
"""Run packaged ``segment_text`` under native CPython (parity reference).

Prints one compact JSON object: {result, package, forbiddenModules,
processPoolModules}. Used by tests/wasm/segment-parity.test.ts.

The entry point is ``pandrator.browser_core`` — the SAME generated package
the Pyodide worker loads — so this is not a different implementation.
``processPoolModules`` records whether the run pulled in the native
``ProcessPoolExecutor`` stack: the browser path must stay sequential
(M05.7/M05.12), so it must always be an empty list.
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
POOL_MODULES = ("concurrent.futures.process", "multiprocessing")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(f"usage: {argv[0]} <text-file>", file=sys.stderr)
        return 2
    python_root = os.environ.get("PANDRATOR_BROWSER_PYTHON", DEFAULT_PYTHON_ROOT)
    sys.path.insert(0, os.path.join(python_root, "pandrator-core.zip"))

    from pandrator.browser_core import api

    with open(argv[1], encoding="utf-8") as stream:
        text = stream.read()
    result = api.segment_text(text, {"language": "en"})
    loaded = sorted(sys.modules)
    forbidden = [
        name for name in loaded
        if any(name == banned or name.startswith(banned + ".") for banned in BANNED_MODULES)
    ]
    pool = sorted(name for name in sys.modules if name.startswith(POOL_MODULES))
    payload = {
        "result": result,
        "package": api.package_info(),
        "forbiddenModules": forbidden,
        "processPoolModules": pool,
    }
    json.dump(payload, sys.stdout, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

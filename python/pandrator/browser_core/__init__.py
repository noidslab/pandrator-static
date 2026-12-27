"""Portable entry points shared by CPython and the static Pyodide application.

Only standard-library and deterministic shared modules may be imported here.
The browser ships these sources unchanged under their canonical package paths;
native services and optional model libraries remain outside that archive.
"""

from __future__ import annotations

__all__ = ["PACKAGE_CORE_VERSION"]

#: Version of the portable core contract. Bump when the entry-point request
#: or response shapes change; the packaging manifest records it.
PACKAGE_CORE_VERSION = "1"

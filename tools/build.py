#!/usr/bin/env python3
"""Build CircuitLens as a self-contained static site.

Source files live in dev/ and src/. Generated pages are written to the repo
root (GitHub Pages) and to dist/, site/, and deploy/ (local preview/deployment
compatibility). No /tmp files, current-directory assumptions, or secret files
are required.
"""
from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "dev" / "index.html"
CSS_FILE = ROOT / "src" / "app.css"
JS_ORDER = (
    "solver", "netlist", "flow", "schematic", "three", "plot",
    "analyses", "library", "ai", "store", "auth", "accounts", "tutor", "ui",
)
OUTPUTS = (
    ROOT / "index.html",
    ROOT / "dist" / "index.html",
    ROOT / "site" / "index.html",
    ROOT / "deploy" / "index.html",
)


def minify_bundle() -> str:
    terser = ROOT / "node_modules" / ".bin" / "terser"
    if not terser.exists():
        raise RuntimeError("Terser is not installed. Run `npm ci` first.")

    pieces: list[str] = []
    for name in JS_ORDER:
        source = ROOT / "src" / f"{name}.js"
        if not source.is_file():
            raise RuntimeError(f"Missing application module: {source.relative_to(ROOT)}")
        proc = subprocess.run(
            ["node", str(terser), str(source), "--compress", "--mangle", "--comments", "false"],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
        )
        if proc.returncode:
            raise RuntimeError(f"Terser failed for {source.name}: {proc.stderr.strip()}")
        pieces.append(proc.stdout.strip())
    return "\n;\n".join(pieces)


def build() -> tuple[int, str]:
    if not TEMPLATE.is_file():
        raise RuntimeError("Missing source page: dev/index.html")
    if not CSS_FILE.is_file():
        raise RuntimeError("Missing source stylesheet: src/app.css")

    html = TEMPLATE.read_text(encoding="utf-8")
    css = CSS_FILE.read_text(encoding="utf-8")
    bundle = minify_bundle()

    if re.search(r"</style", css, re.IGNORECASE):
        raise RuntimeError("The stylesheet contains a closing style tag and cannot be safely inlined")
    if re.search(r"</script", bundle, re.IGNORECASE):
        raise RuntimeError("The JavaScript bundle contains a closing script tag and cannot be safely inlined")

    html, css_count = re.subn(
        r'<link\b(?=[^>]*\bhref=["\']/src/app\.css["\'])[^>]*>',
        lambda _m: "<style>\n" + css + "\n</style>",
        html,
        count=1,
        flags=re.IGNORECASE,
    )
    if css_count != 1:
        raise RuntimeError("Expected exactly one source stylesheet link in dev/index.html")

    html, script_count = re.subn(
        r'<script\s+src=["\']/src/[A-Za-z0-9_-]+\.js["\']\s*>\s*</script>\s*',
        "",
        html,
        flags=re.IGNORECASE,
    )
    if script_count != len(JS_ORDER):
        raise RuntimeError(
            f"Expected {len(JS_ORDER)} local source script tags, removed {script_count}; "
            "update JS_ORDER and dev/index.html together."
        )

    if os.environ.get("CL_DEFAULT_KEY", "").strip():
        raise RuntimeError(
            "Refusing to embed CL_DEFAULT_KEY in public HTML. Put the Google AI Studio key in "
            "the server-only GOOGLE_AI_STUDIO_API_KEY environment variable instead."
        )
    raw_shared = os.environ.get("CL_SHARED_AI_ENABLED", "").strip().lower()
    if raw_shared not in ("", "0", "false", "no", "1", "true", "yes"):
        raise RuntimeError("CL_SHARED_AI_ENABLED must be a boolean: 1/true or 0/false")
    shared_enabled = raw_shared in ("1", "true", "yes")

    injected = ""
    if shared_enabled:
        # This public feature flag contains no credentials. The API independently
        # verifies Firebase ID tokens and applies a server-side Firestore quota.
        injected += "<script>window.CL_SHARED_AI_ENABLED=true;</script>\n"
    injected += "<script>\n" + bundle + "\n</script>\n"
    html, body_count = re.subn(r"</body\s*>", lambda _m: injected + "</body>", html, count=1, flags=re.IGNORECASE)
    if body_count != 1:
        raise RuntimeError("Source template must contain one closing </body>")

    if re.search(r'<script\s+src=["\']/src/', html, re.IGNORECASE):
        raise RuntimeError("Built output still refers to unbundled /src scripts")
    if '<link rel="stylesheet" href="/src/app.css">' in html:
        raise RuntimeError("Built output still refers to the source stylesheet")

    payload = html.encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    for target in OUTPUTS:
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(target.suffix + ".tmp")
        temporary.write_bytes(payload)
        temporary.replace(target)

    print(f"Built {len(payload):,} bytes ({digest[:16]})")
    print("  -> " + ", ".join(str(p.relative_to(ROOT)) for p in OUTPUTS))
    if shared_enabled:
        print("Shared AI proxy enabled; server credentials are not embedded in the page.")
    else:
        print("Shared AI proxy disabled; simulation, library, and student-owned keys remain available.")
    return len(payload), digest


def main() -> int:
    try:
        build()
        return 0
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f"Build failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

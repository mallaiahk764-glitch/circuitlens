#!/usr/bin/env python3
"""Static structure and build-artifact checks for CircuitLens."""
from __future__ import annotations

import hashlib
import importlib.util
import re
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class AuditParser(HTMLParser):
    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ids: list[str] = []
        self.buttons: list[dict[str, str | None]] = []
        self.inputs: list[dict[str, str | None]] = []
        self.labels: list[dict[str, str | None]] = []
        self.events: list[tuple[str, str]] = []
        self.scripts: list[str] = []
        self.stylesheets: list[str] = []
        self.stack: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = dict(attrs)
        self.events.append(("start", tag))
        if a.get("id"):
            self.ids.append(str(a["id"]))
        if tag == "button":
            self.buttons.append(a)
        if tag in {"input", "textarea", "select"}:
            a["_inside_label"] = "label" in self.stack
            self.inputs.append(a)
        if tag not in self.VOID:
            self.stack.append(tag)
        if tag == "label":
            self.labels.append(a)
        if tag == "script" and a.get("src"):
            self.scripts.append(str(a["src"]))
        if tag == "link" and "stylesheet" in (a.get("rel") or "").split():
            self.stylesheets.append(str(a.get("href") or ""))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        self.events.append(("end", tag))
        if tag in self.stack:
            index = len(self.stack) - 1 - self.stack[::-1].index(tag)
            del self.stack[index:]


def audit(path: Path) -> list[str]:
    errors: list[str] = []
    text = path.read_text(encoding="utf-8")
    parser = AuditParser()
    parser.feed(text)
    parser.close()

    duplicates = [key for key, count in Counter(parser.ids).items() if count > 1]
    if duplicates:
        errors.append(f"duplicate IDs: {duplicates}")

    main_open = False
    footer_inside_main = False
    for action, tag in parser.events:
        if action == "start" and tag == "main":
            main_open = True
        elif action == "start" and tag == "footer":
            footer_inside_main = footer_inside_main or main_open
        elif action == "end" and tag == "main":
            main_open = False
    if footer_inside_main:
        errors.append("footer must be outside the main landmark")

    for button in parser.buttons:
        if not button.get("type"):
            errors.append(f"button without explicit type: #{button.get('id') or '(unnamed)'}")
            break

    label_for = {str(x.get("for")) for x in parser.labels if x.get("for")}
    for inp in parser.inputs:
        if (inp.get("type") or "").lower() == "hidden":
            continue
        ident = str(inp.get("id") or "")
        if inp.get("aria-label") or inp.get("aria-labelledby") or ident in label_for or inp.get("_inside_label"):
            continue
        errors.append(f"form control lacks an accessible name: #{ident or inp.get('type') or 'control'}")
        break

    if len(re.findall(r"<main\b", text, re.I)) != 1:
        errors.append("expected exactly one main landmark")
    if len(re.findall(r"<footer\b", text, re.I)) != 1:
        errors.append("expected exactly one footer landmark")

    if path.name == "index.html" and path.parent.name != "dev":
        if "window.CL_DEFAULT_KEY" in text:
            errors.append("built page must not embed a provider API key")
        if parser.scripts:
            errors.append(f"built page has external scripts: {parser.scripts}")
        if parser.stylesheets:
            errors.append(f"built page has external stylesheets: {parser.stylesheets}")
        if "class=\"cl-schematic\"" not in text:
            # A static page should still carry its app bundle; the schematic is
            # generated after boot, so check the distinctive module instead.
            if "schematic" not in text[: text.find("</body>")]:
                errors.append("built page does not appear to contain the application bundle")
    return errors


def main() -> int:
    paths = [ROOT / "dev" / "index.html", ROOT / "index.html", ROOT / "dist" / "index.html"]
    failures = 0
    for path in paths:
        if not path.is_file():
            print(f"FAIL {path.relative_to(ROOT)} is missing")
            failures += 1
            continue
        problems = audit(path)
        if problems:
            print(f"FAIL {path.relative_to(ROOT)}")
            for problem in problems:
                print("  - " + problem)
            failures += 1
        else:
            print(f"PASS {path.relative_to(ROOT)}: landmarks, controls and assets")

    outputs = [ROOT / "index.html", ROOT / "dist" / "index.html", ROOT / "site" / "index.html", ROOT / "deploy" / "index.html"]
    hashes = {path: hashlib.sha256(path.read_bytes()).hexdigest() for path in outputs if path.exists()}
    if len(hashes) != len(outputs):
        print("FAIL one or more generated site copies are missing")
        failures += 1
    elif len(set(hashes.values())) != 1:
        print("FAIL generated HTML copies are not byte-identical")
        failures += 1
    else:
        print(f"PASS generated HTML copies match: {next(iter(hashes.values()))[:16]}")

    spec = importlib.util.spec_from_file_location("circuitlens_publish_manifest", ROOT / "tools" / "publish.py")
    if not spec or not spec.loader:
        print("FAIL could not load the publish manifest")
        failures += 1
    else:
        publish = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(publish)
        missing_publish_files = [name for name in publish.ALL if not (ROOT / name).is_file()]
        if missing_publish_files:
            print("FAIL publish manifest references missing files: " + ", ".join(missing_publish_files))
            failures += 1
        else:
            print(f"PASS publish manifest: {len(publish.ALL)} existing files")

    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())

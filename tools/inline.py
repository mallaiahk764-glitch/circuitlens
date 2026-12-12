#!/usr/bin/env python3
"""Compatibility entry point for the old build command.

`tools/build.py` now minifies, inlines, and writes all output pages in one
reproducible step. Keep this wrapper for older deployment scripts.
"""
from build import build

if __name__ == "__main__":
    build()

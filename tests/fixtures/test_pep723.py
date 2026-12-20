# /// script
# dependencies = [
#   "rich>=13.0",
# ]
# requires-python = ">=3.12"
# ///

"""Smoke test for PEP 723 inline metadata with uv runtime."""

from rich import print as rprint
import json
import sys

rprint("[green]PEP 723 script executed successfully![/green]")
print(json.dumps({"status": "ok", "python": sys.version}))

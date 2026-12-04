"""settler show <environment>: print the resolved, masked settings."""
from __future__ import annotations

import json
import sys

from .loader import load_settings
from .schema import validate
from .secrets import mask


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2 or args[0] != "show":
        print("usage: settler show <environment>", file=sys.stderr)
        return 2
    settings = load_settings(args[1])
    print(json.dumps(mask(settings), indent=2, sort_keys=True))
    problems = validate(settings)
    for problem in problems:
        print(f"warning: {problem}", file=sys.stderr)
    return 1 if problems else 0

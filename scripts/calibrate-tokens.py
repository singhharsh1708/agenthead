"""Recount the frozen corpus with a locally supplied Hugging Face tokenizer.json.

Usage: python scripts/calibrate-tokens.py /path/to/tokenizer.json
Requires the Python tokenizers package in the caller's environment. Does not
install packages, download models, or make model/API calls.
"""

import hashlib
import json
import sys
from pathlib import Path

from tokenizers import Tokenizer

fixture = Path(__file__).resolve().parents[1] / "packages/core/src/compressors/fixtures/token-calibration.json"
corpus = json.loads(fixture.read_text())
vocabulary = Path(sys.argv[1])
if hashlib.sha256(vocabulary.read_bytes()).hexdigest() != corpus["vocabularySha256"]:
    raise SystemExit("Tokenizer hash does not match the recorded calibration")
tokenizer = Tokenizer.from_file(str(vocabulary))
for kind in ("code", "prose"):
    samples = [sample for sample in corpus["samples"] if sample["kind"] == kind]
    for sample in samples:
        actual = len(tokenizer.encode(sample["text"], add_special_tokens=False).ids)
        if actual != sample["tokens"]:
            raise SystemExit(f"Token count drift: {sample['source']}")
    size = sum(len(sample["text"].encode()) for sample in samples)
    tokens = sum(sample["tokens"] for sample in samples)
    print(f"{kind}: {size} bytes, {tokens} tokens, {size / tokens:.3f} bytes/token")

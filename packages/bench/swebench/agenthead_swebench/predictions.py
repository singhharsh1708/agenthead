"""Predictions JSONL in the format the SWE-bench harness reads.

One JSON object per line with instance_id, model_name_or_path and model_patch.
The harness keys predictions by instance_id, so one file holds one patch per
instance; keep each arm and repeat in its own file.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Iterable, Mapping

REQUIRED = ("instance_id", "model_name_or_path", "model_patch")
_SAFE_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")


def make_prediction(instance_id: str, model_name: str, patch: str) -> dict[str, str]:
    if not instance_id:
        raise ValueError("instance_id is empty")
    # The harness uses the model name as a directory name and in report paths.
    if not _SAFE_MODEL.match(model_name):
        raise ValueError(f"model name {model_name!r} must match {_SAFE_MODEL.pattern}")
    return {
        "instance_id": instance_id,
        "model_name_or_path": model_name,
        "model_patch": patch,
    }


def render(predictions: Iterable[Mapping[str, str]]) -> str:
    seen: set[str] = set()
    lines = []
    for prediction in predictions:
        missing = [key for key in REQUIRED if not isinstance(prediction.get(key), str)]
        if missing:
            raise ValueError(f"prediction lacks string fields: {', '.join(missing)}")
        if prediction["instance_id"] in seen:
            raise ValueError(f"duplicate prediction for {prediction['instance_id']}")
        seen.add(prediction["instance_id"])
        lines.append(
            json.dumps({key: prediction[key] for key in REQUIRED}, ensure_ascii=False)
        )
    return "".join(line + "\n" for line in lines)


def write(path: Path, predictions: Iterable[Mapping[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(render(predictions), encoding="utf-8")


def read(path: Path) -> list[dict[str, str]]:
    out = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"{path}:{number}: not JSON ({error})") from error
        missing = [key for key in REQUIRED if not isinstance(record.get(key), str)]
        if missing:
            raise ValueError(f"{path}:{number}: missing string fields {missing}")
        out.append(record)
    return out

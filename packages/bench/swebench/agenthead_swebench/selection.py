"""Pick SWE-bench instances by id or by a seeded sample stratified by repo.

Pure standard library, so it can be tested without the dataset or Docker.
"""

from __future__ import annotations

import hashlib
import random
from collections import defaultdict
from typing import Iterable, Mapping, Sequence


def _repo_seed(seed: int, repo: str) -> int:
    digest = hashlib.sha256(f"{seed}\0{repo}".encode()).digest()
    return int.from_bytes(digest[:8], "big")


def allocate(counts: Mapping[str, int], n: int) -> dict[str, int]:
    """Split n draws across repos in proportion to their size (largest remainder).

    Ties between equal remainders go to the repo whose name sorts first, so the
    split never depends on dict order.
    """
    total = sum(counts.values())
    if not 0 <= n <= total:
        raise ValueError(f"sample size {n} is outside 0..{total}")
    shares = {repo: n * size / total for repo, size in counts.items()}
    taken = {repo: int(share) for repo, share in shares.items()}
    left = n - sum(taken.values())
    order = sorted(counts, key=lambda repo: (-(shares[repo] - taken[repo]), repo))
    for repo in order[:left]:
        taken[repo] += 1
    return taken


def stratified_sample(rows: Iterable[Mapping[str, str]], n: int, seed: int) -> list[str]:
    """n instance ids, drawn per repo with a seed that is stable across machines.

    The same rows, n and seed always give the same ids, in sorted order.
    """
    by_repo: dict[str, list[str]] = defaultdict(list)
    for row in rows:
        by_repo[row["repo"]].append(row["instance_id"])
    quota = allocate({repo: len(ids) for repo, ids in by_repo.items()}, n)
    chosen: list[str] = []
    for repo, ids in by_repo.items():
        rng = random.Random(_repo_seed(seed, repo))
        chosen.extend(rng.sample(sorted(ids), quota[repo]))
    return sorted(chosen)


def select_ids(
    rows: Sequence[Mapping[str, str]],
    ids: Sequence[str] | None = None,
    sample: int | None = None,
    seed: int = 0,
    repos: Sequence[str] | None = None,
) -> list[str]:
    """Explicit ids (in the order given), a stratified sample, or every instance.

    `repos` narrows the pool before sampling, so a sample of N is N within those repos.
    """
    if ids is not None and sample is not None:
        raise ValueError("choose instance ids or a sample, not both")
    known = {row["instance_id"] for row in rows}
    if ids is not None:
        unique = list(dict.fromkeys(ids))
        missing = [i for i in unique if i not in known]
        if missing:
            raise ValueError(f"unknown instance ids: {', '.join(missing)}")
        return unique
    pool = [row for row in rows if repos is None or row["repo"] in set(repos)]
    if repos is not None and not pool:
        raise ValueError(f"no instances in repos: {', '.join(repos)}")
    if sample is None:
        return sorted(row["instance_id"] for row in pool)
    return stratified_sample(pool, sample, seed)

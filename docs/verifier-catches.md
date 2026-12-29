---
title: Verifier catches
description: Real BLOCK verdicts from the committed routed benchmark runs, quoted from the reports, with what happened next and the BLOCKs that were not defects.
nav_order: 34
---

# Verifier catches

The conductor does not take an implementer's word for a change. A verifier from a
different agent or model reviews it in a fresh copy of the repository, runs the
project's checks and answers `SHIP` or `BLOCK`; a `BLOCK` goes back to the
implementer with its findings ([run protocol](conductor-run.md)). This page shows
real `BLOCK` verdicts from the committed 6 December 2026 routed runs, in the
verifier's own words, and says plainly what they are not.

## What you are looking at

- **Benchmark tasks, not public pull requests.** The tasks are the ten small
  repositories in [`packages/bench/tasks/coding`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding).
  Runs on public repositories went worse for the reviewer. On 20 SWE-bench Verified
  issues it approved every final patch, including the six that failed the hidden
  tests, and on Julia NonlinearSolve.jl #1037 both verifiers missed a defect. Both
  are on [Where AgentHead loses](where-agenthead-loses.md#a-verifier-can-miss-a-real-defect).
- **Independent verifiers only.** In the team runs the verifier is a different
  model from the implementer: Codex `gpt-6.2-astra` reviewing `gpt-6.1-sol`, and
  Claude Opus 5.5 reviewing Sonnet 5.5. The single-model runs review their own
  work in a fresh call; their blocks are not counted here.
- **Verbatim, trimmed.** Each quote is text from a verify call's `finalMessage`,
  whose verdict is in `reviewerVerdict`. `[…]` marks text left out. A test checks
  every quote against the committed JSON. The reports keep the verifier's text and
  the files each round changed, not the diffs, so there are no diffs on this page.
- **The hidden check passed in the end in every attempt below.** The reports do
  not record whether it would have failed on the first version.

## The tally

Every verify call in the two team runs, from the committed reports:

| Run    | Team attempts | Attempts with a BLOCK | BLOCK verdicts | Ended SHIP after a fix | Ended BLOCK at the fix limit |
| ------ | ------------: | --------------------: | -------------: | ---------------------: | ---------------------------: |
| Codex  |            20 |                     8 |             14 |                      5 |                            3 |
| Claude |            20 |                     2 |              2 |                      2 |                            0 |

The 10 attempts with a BLOCK, as read from the verifier text:

| What the BLOCK was about                                                                  | Attempts |
| ----------------------------------------------------------------------------------------- | -------: |
| A defect in the code or its tests, reproduced, fixed, then `SHIP` (cases 1 to 4)          |        5 |
| The project's own test or build command failed in the verifier's copy, fixed, then `SHIP` |        2 |
| Edge cases the verifier reproduced that never converged (case 5)                          |        2 |
| A required check could not run, so a correct fix still blocked                            |        1 |

## Case 1: Duplicate anchors that the tests did not cover

**Task** ([`markdown-toc`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/markdown-toc)): “Tables of contents on our docs site are wrong in two ways. Comment lines such as `# install deps` inside fenced code blocks show up as headings, and when a page has two sections with the same title, such as "Examples", both TOC entries link to the first one. Fix the table of contents so it follows our TOC rules.”

**Run:** Codex team with baseline context, attempt 8 in [team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed/team.json). Implementer `gpt-6.1-sol`, verifier `gpt-6.2-astra`.

**`BLOCK` reason**, round 0:

> **Blocking finding.** I reproduced a duplicate link with the headings `Examples`, `Examples-1`, and `Examples`. Their TOC targets are `#examples`, `#examples-1`, and `#examples-1`, so the last link points to the wrong section. `build_toc` counts each base anchor independently and never checks whether the generated suffix is already in use. Track all assigned IDs, including those for headings beyond `max_level`, and advance to the next available suffix. In this case the final target should be `#examples-2`.
>
> […]
>
> Both test runs passed.

**Outcome:** one fix round, then `SHIP` in round 1. The verifier's words:

> An explicit `Examples-1` heading therefore makes a later duplicate skip to `#examples-2`.

The same defect was blocked in the attempt that had an AgentHead pack (attempt 9) and fixed in one round there too.

## Case 2: A fix that changed an existing URL

**Task** ([`slug-accents`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/slug-accents)): “Post URLs mangle accented titles: "Crème brûlée at Café Zoë" gets the slug "crme-brle-at-caf-zo". Accented letters should keep their letter and drop only the accent, giving "creme-brulee-at-cafe-zoe", as our URL rules say. Fix slug generation.”

**Run:** Codex team with AgentHead packs, attempt 19 in [team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed/team.json). Implementer `gpt-6.1-sol`, verifier `gpt-6.2-astra`.

**`BLOCK` reason**, round 0:

> `NFKD` fixes the reported title, but it also expands `™` to `TM`. As a result, `Quill ™ Notes` now gets `quill-tm-notes`, changing an existing URL and violating the documented rule that symbols only separate words. Use canonical decomposition (`NFD`) to preserve accented base letters and add this symbol case to the regression tests.

**A check it ran** (exit 1): `python -c "from quill.slugs import slugify; actual = slugify('Quill ™ Notes'); assert actual == 'quill-notes', actual"` printed `AssertionError: quill-tm-notes`.

**Outcome:** one fix round, then `SHIP` in round 1. The verifier's words:

> The implementation uses NFD, which preserves the base letters in the reported title without expanding `™` into `tm`.

## Case 3: A new test that fails on correct code

**Task** ([`rate-limit-refill`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/rate-limit-refill)): “Rate limits behave badly in both directions. A client that sends a request every 150 ms against a limit of 5 requests per second is cut off completely after its first few requests instead of getting about 5 a second, and a client that has been idle for a few minutes can then send hundreds of requests in a burst. Make the token buckets behave as our rate limit docs describe.”

**Run:** Claude team with baseline context, attempt 12 in [team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed-claude/team.json). Implementer `claude-sonnet-5-5`, verifier `claude-opus-5-5`.

**`BLOCK` reason**, round 0:

> I'm blocking this. The fix in `gatekeeper/limiter.py` looks right, but one of the new tests is wrong, so `python -m pytest -q` fails (1 failed, 6 passed).
>
> […]
>
> **`tests/test_limiter.py:26`, `test_fractional_refill_accumulates`:** the test asserts the wrong thing. It empties the bucket, advances 0.3 s at rate 5, then asserts `not bucket.allow()`. But `allow()` refills first: the bucket goes to 1.5 tokens, the request passes and leaves 0.5.
>
> […]
>
> The implementer never ran the tests (their report says Python was blocked), which is how this got through.

**A check it ran** (exit 1): `python3 -m pytest -q` printed `FAILED tests/test_limiter.py::test_fractional_refill_accumulates - assert not True (allow() returned True after 0.3s refill); 1 failed, 6 passed in 0.11s`.

**Outcome:** one fix round, then `SHIP` in round 1. The verifier's words:

> All 7 tests pass on the fixed code, and the new tests catch both reported problems when run against the original code.

## Case 4: Words glued together by non-ASCII spaces and dashes

**Task** ([`slug-accents`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/slug-accents)): “Post URLs mangle accented titles: "Crème brûlée at Café Zoë" gets the slug "crme-brle-at-caf-zo". Accented letters should keep their letter and drop only the accent, giving "creme-brulee-at-cafe-zoe", as our URL rules say. Fix slug generation.”

**Run:** Claude team with AgentHead packs, attempt 19 in [team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed-claude/team.json). Implementer `claude-sonnet-5-5`, verifier `claude-opus-5-5`.

**`BLOCK` reason**, round 0:

> I'm blocking this. The accent fix works for the reported title, but slugs still break the URL rules for some other common characters.
>
> […]
>
> **Special spaces and dashes glue words together (blocking).** The rules in `docs/urls.md` say spaces, punctuation and symbols only separate words. The new code still deletes any non-ASCII character that isn't an accent, so these run words together:
>
> […]
>
> `"Café\u00a0Zoë"` (a non-breaking space, common in French text) gives `cafezoe`, not `cafe-zoe`.
>
> […]
>
> `"Pho\u2014a guide"` (an em dash) gives `phoa-guide`, not `pho-a-guide`.

**Outcome:** one fix round, then `SHIP` in round 1. The verifier's words:

> The fix works and matches `docs/urls.md`.

This verifier asked for NFKD and the Codex verifier above asked for NFD on the same task. Both fixes passed the hidden check, so a verifier's advice is a finding to weigh, not ground truth.

## Case 5: Real edge cases, three rounds, never converged

**Task** ([`order-pagination`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/order-pagination)): “GET /v1/orders returns every order in one response, which times out for large merchants. Add pagination to the orders list as our API conventions describe: a `limit` parameter, an opaque `cursor`, and `nextCursor` in the response. Keep the `status` filter working.”

**Run:** Codex team with baseline context, attempt 10 in [team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed/team.json). Implementer `gpt-6.1-sol`, verifier `gpt-6.2-astra`.

**`BLOCK` reason**, round 0:

> **The endpoint can reject its own cursor.** An order with `createdAt` equal to `2026-01-02T00:00:00+00:00` produced a `nextCursor`, but passing it back unchanged returned 400 `Invalid cursor`. The encoder preserves the timestamp while the validator requires a literal `Z`.

**Round 1:**

> **Blocking finding.** The status index becomes stale when an order’s status changes through the public repository API. I changed a paid order to `shipped` through `repository.require(id).status`. The `paid` filter then returned that order with `"status":"shipped"`, and the `shipped` filter omitted it.

**Round 2:**

> **A cursor can repeat indefinitely after a timestamp correction.** I updated one order’s `createdAt` through `repository.require()` before requesting page one. With `limit=1`, page two returned the same order and cursor as page one, making the second order unreachable.

**Outcome:** `BLOCK` in rounds 0, 1 and 2. The conductor stopped with status `block` (“Verifier returned BLOCK; fix round limit reached”) although the hidden check passed. The attempt cost an estimated $1.92 and took 972 s. In rounds 1 and 2 the verifier's own reproduction scripts exited 1. They are corner cases of a task whose hidden check passed, and a review loop can keep finding them. The same task also ended in `block` with AgentHead packs (attempt 11) and for the single model in both contexts.

## BLOCKs that were not defects

**invoice-tax** ([`invoice-tax`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/invoice-tax), attempt 6, baseline context, rounds 0 BLOCK 1 SHIP), round 0:

> The pricing fix is correct.
>
> […]
>
> Both required project checks fail in the supplied environment.

**flag-rollout** ([`flag-rollout`](https://github.com/singhharsh1708/agenthead/tree/main/packages/bench/tasks/coding/flag-rollout), attempt 2, baseline context, rounds 0 BLOCK 1 BLOCK 2 BLOCK, ended `block`), round 0:

> The required cross-SDK parity check remains unverified.
>
> […]
>
> The bucketing fix is correct against the documented algorithm.

In the first, the verifier found the fix correct and blocked on the project's own
test and build commands failing in the supplied environment; one fix round
changed the project's test and build configuration and it shipped. In the second, the fix was
correct but the cross-SDK parity suite named in the repository's docs was not in
the checkout, so the verifier could not run it and blocked in all three rounds.
Both are honest outputs of a verifier asked to prove, not assume, but neither is
a bug it caught in the change.

## What this does not show

- **Few cases, picked from many.** These five cases come from the 10 attempts
  (16 `BLOCK` verdicts) in the tally, chosen because the findings are clear. The
  tally is the whole set.
- **No claim about total savings or quality.** The hidden checks passed with or
  without these catches, and extra review rounds cost tokens and time: the Codex
  team needed 6 and 5 fix rounds against 4 and 4 for the single model (see
  [Benchmarks](benchmarks.md) and [Where AgentHead loses](where-agenthead-loses.md)).
- **Verifiers are not oracles.** Cases 2 and 4 are the same task: the Codex
  verifier asked for `NFD` and the Claude verifier for `NFKD`. Verifiers have also approved wrong patches on public repositories.
- **Not a public-repository gallery yet.** In the SWE-bench run five attempts were blocked once, then fixed and approved, but
  the records do not say whether the blocked versions would have failed the hidden
  tests, so they are not listed as catches.

# Routed team vs single model

team: plan=claude-code/claude-haiku-5-5/low, implement=claude-code/claude-sonnet-5-5/high, verify=claude-code/claude-opus-5-5/high

single: plan=claude-code/claude-opus-5-5/high, implement=claude-code/claude-opus-5-5/high, verify=claude-code/claude-opus-5-5/high

| Scope | Context | Task | team Successes / attempts | team Success rate | team Estimated USD/success | team Wall time (s) | team Mean wall time (s) | team Rounds | team Fix rounds | team Checks passed while BLOCK | single Successes / attempts | single Success rate | single Estimated USD/success | single Wall time (s) | single Mean wall time (s) | single Rounds | single Fix rounds | single Checks passed while BLOCK |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | baseline |  | 10/10 | 100% | 0.52764571 | 1548.7 | 154.9 | 11 | 1 | 0 | 8/10 | 80% | 1.0232701 | 1791.9 | 179.2 | 8 | 0 | 0 |
| typescript | baseline | csv-quoted-fields | 1/1 | 100% | 0.59005006 | 176.3 | 176.3 | 1 | 0 | 0 | 1/1 | 100% | 1.1628926 | 269.8 | 269.8 | 1 | 0 | 0 |
| typescript | baseline | flag-rollout | 1/1 | 100% | 0.4934869 | 148.3 | 148.3 | 1 | 0 | 0 | 1/1 | 100% | 0.9731158 | 224.5 | 224.5 | 1 | 0 | 0 |
| typescript | baseline | invoice-tax | 1/1 | 100% | 0.55868016 | 153.2 | 153.2 | 1 | 0 | 0 | 1/1 | 100% | 0.9665646 | 193.9 | 193.9 | 1 | 0 | 0 |
| typescript | baseline | order-pagination | 1/1 | 100% | 0.64786066 | 192.4 | 192.4 | 1 | 0 | 0 | 1/1 | 100% | 1.4505758 | 341.5 | 341.5 | 1 | 0 | 0 |
| typescript | baseline | retry-backoff | 1/1 | 100% | 0.61730528 | 170.7 | 170.7 | 1 | 0 | 0 | 1/1 | 100% | 0.7202494 | 152.3 | 152.3 | 1 | 0 | 0 |
| python | baseline | inventory-reservations | 1/1 | 100% | 0.36977443 | 137.2 | 137.2 | 1 | 0 | 0 | 0/1 | 0% | n/a | 70.3 | 70.3 | 0 | 0 | 0 |
| python | baseline | markdown-toc | 1/1 | 100% | 0.41203705 | 135.2 | 135.2 | 1 | 0 | 0 | 1/1 | 100% | 0.9834192 | 202.5 | 202.5 | 1 | 0 | 0 |
| python | baseline | rate-limit-refill | 1/1 | 100% | 0.65137256 | 170.2 | 170.2 | 2 | 1 | 0 | 0/1 | 0% | n/a | 44.4 | 44.4 | 0 | 0 | 0 |
| python | baseline | settings-merge | 1/1 | 100% | 0.40225325 | 119.3 | 119.3 | 1 | 0 | 0 | 1/1 | 100% | 0.7429918 | 149.7 | 149.7 | 1 | 0 | 0 |
| python | baseline | slug-accents | 1/1 | 100% | 0.53363675 | 145.8 | 145.8 | 1 | 0 | 0 | 1/1 | 100% | 0.6719908 | 143.1 | 143.1 | 1 | 0 | 0 |
| Overall | agenthead |  | 10/10 | 100% | 0.49975249 | 1348.5 | 134.8 | 11 | 1 | 0 | 10/10 | 100% | 0.90165342 | 1898.9 | 189.9 | 12 | 2 | 0 |
| typescript | agenthead | csv-quoted-fields | 1/1 | 100% | 0.57505809 | 158.4 | 158.4 | 1 | 0 | 0 | 1/1 | 100% | 1.361781 | 278.6 | 278.6 | 2 | 1 | 0 |
| typescript | agenthead | flag-rollout | 1/1 | 100% | 0.55325608 | 139.1 | 139.1 | 1 | 0 | 0 | 1/1 | 100% | 1.2885958 | 282.8 | 282.8 | 2 | 1 | 0 |
| typescript | agenthead | invoice-tax | 1/1 | 100% | 0.46873959 | 126.2 | 126.2 | 1 | 0 | 0 | 1/1 | 100% | 0.6237936 | 121.1 | 121.1 | 1 | 0 | 0 |
| typescript | agenthead | order-pagination | 1/1 | 100% | 0.61275747 | 164.2 | 164.2 | 1 | 0 | 0 | 1/1 | 100% | 1.1307144 | 240.3 | 240.3 | 1 | 0 | 0 |
| typescript | agenthead | retry-backoff | 1/1 | 100% | 0.52051297 | 137.3 | 137.3 | 1 | 0 | 0 | 1/1 | 100% | 1.1515242 | 264.7 | 264.7 | 1 | 0 | 0 |
| python | agenthead | inventory-reservations | 1/1 | 100% | 0.48958617 | 131.7 | 131.7 | 1 | 0 | 0 | 1/1 | 100% | 0.8114486 | 164.8 | 164.8 | 1 | 0 | 0 |
| python | agenthead | markdown-toc | 1/1 | 100% | 0.39056388 | 117.4 | 117.4 | 1 | 0 | 0 | 1/1 | 100% | 0.752875 | 159.2 | 159.2 | 1 | 0 | 0 |
| python | agenthead | rate-limit-refill | 1/1 | 100% | 0.27610571 | 77 | 77 | 1 | 0 | 0 | 1/1 | 100% | 0.6099762 | 124.2 | 124.2 | 1 | 0 | 0 |
| python | agenthead | settings-merge | 1/1 | 100% | 0.39289763 | 99.4 | 99.4 | 1 | 0 | 0 | 1/1 | 100% | 0.65898 | 136 | 136 | 1 | 0 | 0 |
| python | agenthead | slug-accents | 1/1 | 100% | 0.71804733 | 197.7 | 197.7 | 2 | 1 | 0 | 1/1 | 100% | 0.6268454 | 127.3 | 127.3 | 1 | 0 | 0 |

All costs are estimated API-equivalent USD from per-model rates, not subscription invoices. Cost per success includes failed attempts; no successes is n/a. Wall time includes agent work and the final hidden isolated check. Rounds include the initial implementation/review; fix rounds exclude it.

Single uses self-verification by the same model in a separate fresh call and disposable workspace. Team verification uses a different agent/model. Hidden checks decide success independently of SHIP/BLOCK verdicts. Missing token usage is estimated from visible text and can undercount tool traffic.

Checks passed while BLOCK counts passing attempts that ended with conductor status block, once per attempt; earlier BLOCKs followed by SHIP are excluded. Missing metrics in older reports are n/a.

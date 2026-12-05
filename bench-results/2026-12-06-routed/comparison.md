# Routed team vs single model

team: plan=codex/gpt-6.1-sol/low, implement=codex/gpt-6.1-sol/high, verify=codex/gpt-6.2-astra/high

single: plan=codex/gpt-6.2-astra/high, implement=codex/gpt-6.2-astra/high, verify=codex/gpt-6.2-astra/high

| Scope | Context | Task | team Successes / attempts | team Success rate | team Estimated USD/success | team Wall time (s) | team Mean wall time (s) | team Rounds | team Fix rounds | team Checks passed while BLOCK | single Successes / attempts | single Success rate | single Estimated USD/success | single Wall time (s) | single Mean wall time (s) | single Rounds | single Fix rounds | single Checks passed while BLOCK |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | baseline |  | 10/10 | 100% | 0.63420308 | 2912.8 | 291.3 | 16 | 6 | 2 | 10/10 | 100% | 0.99705584 | 1832.9 | 183.3 | 14 | 4 | 2 |
| typescript | baseline | csv-quoted-fields | 1/1 | 100% | 0.4463072 | 258.8 | 258.8 | 1 | 0 | 0 | 1/1 | 100% | 0.8922016 | 161.9 | 161.9 | 1 | 0 | 0 |
| typescript | baseline | flag-rollout | 1/1 | 100% | 1.1257004 | 509.2 | 509.2 | 3 | 2 | 1 | 1/1 | 100% | 1.708736 | 382 | 382 | 3 | 2 | 1 |
| typescript | baseline | invoice-tax | 1/1 | 100% | 0.7033232 | 292.8 | 292.8 | 2 | 1 | 0 | 1/1 | 100% | 0.7154384 | 135 | 135 | 1 | 0 | 0 |
| typescript | baseline | order-pagination | 1/1 | 100% | 1.9180284 | 971.6 | 971.6 | 3 | 2 | 1 | 1/1 | 100% | 3.16416 | 540.6 | 540.6 | 3 | 2 | 1 |
| typescript | baseline | retry-backoff | 1/1 | 100% | 0.3650824 | 165.9 | 165.9 | 1 | 0 | 0 | 1/1 | 100% | 0.673448 | 110.8 | 110.8 | 1 | 0 | 0 |
| python | baseline | inventory-reservations | 1/1 | 100% | 0.3123084 | 152.9 | 152.9 | 1 | 0 | 0 | 1/1 | 100% | 0.5468592 | 99.2 | 99.2 | 1 | 0 | 0 |
| python | baseline | markdown-toc | 1/1 | 100% | 0.6596288 | 221.4 | 221.4 | 2 | 1 | 0 | 1/1 | 100% | 0.4818992 | 93.1 | 93.1 | 1 | 0 | 0 |
| python | baseline | rate-limit-refill | 1/1 | 100% | 0.2428296 | 116.6 | 116.6 | 1 | 0 | 0 | 1/1 | 100% | 0.695712 | 98.2 | 98.2 | 1 | 0 | 0 |
| python | baseline | settings-merge | 1/1 | 100% | 0.2996088 | 128.1 | 128.1 | 1 | 0 | 0 | 1/1 | 100% | 0.5791888 | 119 | 119 | 1 | 0 | 0 |
| python | baseline | slug-accents | 1/1 | 100% | 0.2692136 | 95.5 | 95.5 | 1 | 0 | 0 | 1/1 | 100% | 0.5129152 | 93.2 | 93.2 | 1 | 0 | 0 |
| Overall | agenthead |  | 10/10 | 100% | 0.59095924 | 2516 | 251.6 | 15 | 5 | 1 | 10/10 | 100% | 0.977596 | 1849.7 | 185 | 14 | 4 | 2 |
| typescript | agenthead | csv-quoted-fields | 1/1 | 100% | 0.365648 | 230.2 | 230.2 | 1 | 0 | 0 | 1/1 | 100% | 0.7469696 | 171.6 | 171.6 | 1 | 0 | 0 |
| typescript | agenthead | flag-rollout | 1/1 | 100% | 0.4106616 | 188 | 188 | 1 | 0 | 0 | 1/1 | 100% | 1.8821632 | 358.3 | 358.3 | 3 | 2 | 1 |
| typescript | agenthead | invoice-tax | 1/1 | 100% | 0.7400716 | 225.2 | 225.2 | 2 | 1 | 0 | 1/1 | 100% | 0.9561536 | 130 | 130 | 1 | 0 | 0 |
| typescript | agenthead | order-pagination | 1/1 | 100% | 1.939166 | 846 | 846 | 3 | 2 | 1 | 1/1 | 100% | 2.7798928 | 607.3 | 607.3 | 3 | 2 | 1 |
| typescript | agenthead | retry-backoff | 1/1 | 100% | 0.3558632 | 178.8 | 178.8 | 1 | 0 | 0 | 1/1 | 100% | 0.6317952 | 108.7 | 108.7 | 1 | 0 | 0 |
| python | agenthead | inventory-reservations | 1/1 | 100% | 0.3518792 | 176.5 | 176.5 | 1 | 0 | 0 | 1/1 | 100% | 0.5442592 | 93.1 | 93.1 | 1 | 0 | 0 |
| python | agenthead | markdown-toc | 1/1 | 100% | 0.6757656 | 244.9 | 244.9 | 2 | 1 | 0 | 1/1 | 100% | 0.513944 | 105.9 | 105.9 | 1 | 0 | 0 |
| python | agenthead | rate-limit-refill | 1/1 | 100% | 0.25867 | 109.4 | 109.4 | 1 | 0 | 0 | 1/1 | 100% | 0.5864576 | 86.7 | 86.7 | 1 | 0 | 0 |
| python | agenthead | settings-merge | 1/1 | 100% | 0.3162768 | 145.9 | 145.9 | 1 | 0 | 0 | 1/1 | 100% | 0.7104704 | 118.2 | 118.2 | 1 | 0 | 0 |
| python | agenthead | slug-accents | 1/1 | 100% | 0.4955904 | 171.2 | 171.2 | 2 | 1 | 0 | 1/1 | 100% | 0.4238544 | 69.8 | 69.8 | 1 | 0 | 0 |

All costs are estimated API-equivalent USD from per-model rates, not subscription invoices. Cost per success includes failed attempts; no successes is n/a. Wall time includes agent work and the final hidden isolated check. Rounds include the initial implementation/review; fix rounds exclude it.

Single uses self-verification by the same model in a separate fresh call and disposable workspace. Team verification uses a different agent/model. Hidden checks decide success independently of SHIP/BLOCK verdicts. Missing token usage is estimated from visible text and can undercount tool traffic.

Checks passed while BLOCK counts passing attempts that ended with conductor status block, once per attempt; earlier BLOCKs followed by SHIP are excluded. Missing metrics in older reports are n/a.

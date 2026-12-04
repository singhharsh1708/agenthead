# Changelog

All notable changes to gatekeeper are listed here.

## 6.0.7 - 2025-02-22

- Remove an unused helper from the bulk limits (#984)
- Change Retry-After headers to emit warnings once (#477)
- Improve FakeClock performance on large inputs (#812)

## 6.0.6 - 2025-01-25

- Add a JSON reporter for Retry-After headers (#385)
- Fix wrong error text for invalid 429 responses (#916)
- Improve the route groups docs (#803)

## 6.0.5 - 2025-01-23

- Change 429 responses to emit warnings once (#632)
- Improve upstream timeouts performance on large inputs (#167)
- Add support for custom key hashing hooks (#213)
- Change the default for routing to be stricter (#533)
- Change FakeClock to emit warnings once (#470)

## 6.0.4 - 2024-12-26

- Change the default for the bulk limits to be stricter (#181)
- Fix wrong error text for invalid the bulk limits (#769)

## 6.0.3 - 2024-12-11

- Change the default for routing to be stricter (#436)
- Fix wrong error text for invalid the bulk limits (#509)

## 6.0.2 - 2024-11-23

- Remove an unused helper from the key sync (#453)
- Improve the bulk limits performance on large inputs (#926)
- Fix wrong error text for invalid the bulk limits (#181)
- Remove an unused helper from upstream timeouts (#105)
- Remove an unused helper from the bulk limits (#913)

## 6.0.1 - 2024-10-26

- Improve the bulk limits performance on large inputs (#975)
- Improve the FakeClock docs (#737)
- Remove the deprecated the key sync alias (#143)
- Add metrics for routing (#785)
- Fix routing ignoring the configured timeout (#850)

## 6.0.0 - 2024-09-23

- Change FakeClock to read settings lazily (#992)
- Improve the 429 responses docs (#995)
- Fix a race in the key sync on shutdown (#600)
- Fix wrong error text for invalid routing (#702)
- Change the default for upstream timeouts to be stricter (#243)

## 5.0.5 - 2024-09-22

- Add support for custom Retry-After headers hooks (#362)
- Fix a memory leak in long-running the bulk limits (#243)
- Fix upstream timeouts ignoring the configured timeout (#723)
- Add a JSON reporter for upstream timeouts (#854)

## 5.0.4 - 2024-09-15

- Remove an unused helper from key hashing (#904)
- Fix key hashing ignoring the configured timeout (#903)
- Fix a race in the access log on shutdown (#349)
- Remove the deprecated the key sync alias (#228)

## 5.0.3 - 2024-08-17

- Add typed errors for 429 responses (#987)
- Fix a crash when FakeClock is empty (#289)

## 5.0.2 - 2024-07-07

- Fix an off-by-one in the access log (#964)
- Fix a crash when the bulk limits is empty (#513)
- Remove the deprecated 429 responses alias (#138)
- Improve logging around upstream timeouts (#111)
- Fix wrong error text for invalid key hashing (#967)

## 5.0.1 - 2024-06-14

- Improve validation messages in FakeClock (#405)
- Fix route groups ignoring the configured timeout (#977)
- Add a `--dry-run` flag for 429 responses (#556)
- Remove the deprecated the access log alias (#399)
- Add typed errors for the key sync (#576)

## 5.0.0 - 2024-06-19

- Change the key sync to emit warnings once (#628)
- Change the bulk limits to read settings lazily (#335)
- Add support for custom key hashing hooks (#309)

## 4.1.1 - 2024-05-12

- Add typed errors for the bulk limits (#436)
- Add a `--dry-run` flag for key hashing (#782)
- Fix an off-by-one in upstream timeouts (#132)
- Remove the deprecated routing alias (#661)

## 4.1.0 - 2024-05-15

- Fix a memory leak in long-running the bulk limits (#245)
- Change Retry-After headers to emit warnings once (#522)
- Add metrics for route groups (#149)

## 4.0.1 - 2024-04-01

- Remove the deprecated 429 responses alias (#603)
- Change the access log to read settings lazily (#593)
- Add a `--dry-run` flag for the key sync (#294)
- Change the access log to emit warnings once (#780)
- Remove the deprecated key hashing alias (#536)

## 4.0.0 - 2024-03-27

- Add metrics for routing (#996)
- Fix an off-by-one in Retry-After headers (#606)
- Remove the deprecated upstream timeouts alias (#516)

## 3.2.0 - 2024-03-26

- Change the access log to read settings lazily (#117)
- Change upstream timeouts to emit warnings once (#696)
- Fix route groups ignoring the configured timeout (#957)
- Add metrics for the bulk limits (#674)
- Remove an unused helper from routing (#554)

## 3.1.2 - 2024-03-11

- Remove the deprecated routing alias (#290)
- Add typed errors for FakeClock (#384)

## 3.1.1 - 2024-02-27

- Change route groups to emit warnings once (#495)
- Remove the deprecated routing alias (#416)
- Improve logging around 429 responses (#337)

## 3.1.0 - 2024-01-27

- Change the access log to emit warnings once (#379)
- Change the key sync to read settings lazily (#495)
- Remove an unused helper from 429 responses (#448)

## 3.0.0 - 2024-01-27

- Improve the routing docs (#513)
- Remove the deprecated key hashing alias (#260)
- Remove an unused helper from the access log (#237)
- Remove the deprecated Retry-After headers alias (#490)

## 2.3.0 - 2024-01-27

- Improve route groups performance on large inputs (#759)
- Fix a memory leak in long-running the key sync (#949)
- Add metrics for the key sync (#578)

## 2.2.0 - 2023-12-24

- Improve validation messages in the key sync (#175)
- Change the default for route groups to be stricter (#259)
- Change the default for Retry-After headers to be stricter (#529)
- Add a `--dry-run` flag for 429 responses (#477)
- Fix a memory leak in long-running the access log (#912)

## 2.1.1 - 2023-11-15

- Change the default for FakeClock to be stricter (#147)
- Fix an off-by-one in routing (#851)
- Add typed errors for routing (#362)
- Improve validation messages in the key sync (#828)
- Remove an unused helper from the access log (#496)

## 2.1.0 - 2023-11-18

- Change the bulk limits to emit warnings once (#272)
- Add typed errors for the bulk limits (#806)

## 2.0.2 - 2023-11-01

- Change the default for upstream timeouts to be stricter (#280)
- Change the access log to read settings lazily (#253)
- Change the default for the key sync to be stricter (#523)

## 2.0.1 - 2023-10-13

- Remove the deprecated 429 responses alias (#410)
- Improve key hashing performance on large inputs (#173)
- Fix a crash when the access log is empty (#973)
- Fix a memory leak in long-running the key sync (#217)

## 2.0.0 - 2023-10-24

- Change the default for 429 responses to be stricter (#422)
- Improve the the bulk limits docs (#905)
- Remove an unused helper from the bulk limits (#172)
- Add a JSON reporter for the bulk limits (#591)

## 1.2.10 - 2023-09-21

- Add metrics for key hashing (#159)
- Change the default for route groups to be stricter (#881)
- Fix wrong error text for invalid upstream timeouts (#666)
- Add typed errors for Retry-After headers (#485)

## 1.2.9 - 2023-08-05

- Add a JSON reporter for Retry-After headers (#492)
- Add a JSON reporter for routing (#543)
- Remove the deprecated key hashing alias (#140)

## 1.2.8 - 2023-07-21

- Improve 429 responses performance on large inputs (#626)
- Remove an unused helper from upstream timeouts (#697)

## 1.2.7 - 2023-06-06

- Improve the route groups docs (#785)
- Improve routing performance on large inputs (#569)
- Add typed errors for 429 responses (#817)

## 1.2.6 - 2023-06-07

- Fix a race in key hashing on shutdown (#723)
- Add a JSON reporter for upstream timeouts (#837)

## 1.2.5 - 2023-05-01

- Add metrics for route groups (#257)
- Change key hashing to read settings lazily (#809)
- Remove an unused helper from FakeClock (#345)
- Change the default for route groups to be stricter (#204)
- Add a JSON reporter for 429 responses (#983)

## 1.2.4 - 2023-04-22

- Remove the deprecated the access log alias (#515)
- Change the bulk limits to read settings lazily (#517)
- Change the bulk limits to emit warnings once (#787)
- Change the default for key hashing to be stricter (#234)

## 1.2.3 - 2023-03-17

- Improve validation messages in routing (#727)
- Remove an unused helper from routing (#498)
- Fix a race in the access log on shutdown (#357)
- Fix wrong error text for invalid Retry-After headers (#860)
- Remove an unused helper from FakeClock (#363)

## 1.2.2 - 2023-03-10

- Add support for custom Retry-After headers hooks (#196)
- Remove the deprecated upstream timeouts alias (#916)
- Add a JSON reporter for route groups (#608)

## 1.2.1 - 2023-03-08

- Remove an unused helper from route groups (#398)
- Improve validation messages in routing (#849)

## 1.2.0 - 2023-02-06

- Change Retry-After headers to read settings lazily (#569)
- Improve logging around key hashing (#379)

## 1.1.0 - 2023-01-19

- Change route groups to read settings lazily (#534)
- Remove an unused helper from key hashing (#402)
- Remove an unused helper from routing (#965)
- Improve logging around Retry-After headers (#703)
- Add support for custom 429 responses hooks (#242)

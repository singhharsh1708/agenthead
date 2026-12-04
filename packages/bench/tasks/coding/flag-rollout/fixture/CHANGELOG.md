# Changelog

All notable changes to @flagpole/node are listed here.

## 4.11.0 - 2024-11-05

- Add a JSON reporter for rule ordering (#573)
- Add support for custom rule ordering hooks (#145)
- Remove an unused helper from the audit log (#610)
- Fix an off-by-one in the syncer (#690)

## 4.10.0 - 2024-11-17

- Fix a crash when the audit log is empty (#512)
- Improve logging around the audit log (#617)
- Change the FlagStore to emit warnings once (#735)

## 4.9.1 - 2024-11-03

- Improve the startsWith rules docs (#649)
- Add a JSON reporter for semverAtLeast (#268)

## 4.9.0 - 2024-10-22

- Change startsWith rules to read settings lazily (#484)
- Add typed errors for the syncer (#912)
- Change semverAtLeast to emit warnings once (#555)
- Improve validation messages in the FlagStore (#822)

## 4.8.3 - 2024-09-17

- Fix semverAtLeast ignoring the configured timeout (#909)
- Remove the deprecated the FlagStore alias (#973)
- Add a `--dry-run` flag for startsWith rules (#628)

## 4.8.2 - 2024-08-17

- Change the default for the FlagStore to be stricter (#351)
- Add typed errors for semverAtLeast (#199)

## 4.8.1 - 2024-07-03

- Add typed errors for semverAtLeast (#180)
- Remove an unused helper from the audit log (#216)
- Change rule ordering to read settings lazily (#218)
- Fix the syncer ignoring the configured timeout (#784)

## 4.8.0 - 2024-07-19

- Add a JSON reporter for the syncer (#940)
- Remove the deprecated the audit log alias (#182)
- Improve the the FlagStore docs (#635)
- Improve the flag validation docs (#308)
- Fix semverAtLeast ignoring the configured timeout (#651)

## 4.7.1 - 2024-06-26

- Fix startsWith rules ignoring the configured timeout (#233)
- Fix a race in flag validation on shutdown (#493)
- Remove the deprecated startsWith rules alias (#577)
- Add typed errors for the syncer (#750)

## 4.7.0 - 2024-06-20

- Remove an unused helper from allow lists (#592)
- Change the syncer to emit warnings once (#918)

## 4.6.3 - 2024-05-19

- Fix a crash when deny lists is empty (#584)
- Improve logging around the FlagStore (#438)

## 4.6.2 - 2024-04-07

- Add a JSON reporter for allow lists (#275)
- Add a `--dry-run` flag for flag validation (#395)

## 4.6.1 - 2024-03-11

- Add a `--dry-run` flag for deny lists (#656)
- Add typed errors for ETag handling (#355)
- Fix an off-by-one in semverAtLeast (#151)
- Change the FlagStore to read settings lazily (#925)

## 4.6.0 - 2024-03-23

- Remove the deprecated ETag handling alias (#419)
- Remove the deprecated the syncer alias (#948)
- Remove an unused helper from deny lists (#180)
- Improve logging around rule ordering (#193)
- Improve startsWith rules performance on large inputs (#117)

## 4.5.0 - 2024-02-26

- Improve the allow lists docs (#887)
- Fix a crash when deny lists is empty (#501)

## 4.4.1 - 2024-02-18

- Improve logging around ETag handling (#170)
- Change the audit log to read settings lazily (#258)
- Fix a crash when deny lists is empty (#428)
- Remove the deprecated semverAtLeast alias (#908)
- Improve the the syncer docs (#333)

## 4.4.0 - 2024-01-07

- Change the syncer to read settings lazily (#869)
- Improve validation messages in the syncer (#617)
- Improve ETag handling performance on large inputs (#266)

## 4.3.1 - 2023-12-21

- Add support for custom semverAtLeast hooks (#366)
- Add typed errors for semverAtLeast (#510)
- Remove an unused helper from flag validation (#889)

## 4.3.0 - 2023-12-06

- Change rule ordering to emit warnings once (#879)
- Change the audit log to read settings lazily (#364)
- Fix the syncer ignoring the configured timeout (#454)

## 4.2.0 - 2023-11-19

- Fix an off-by-one in deny lists (#580)
- Fix a crash when the FlagStore is empty (#411)
- Change allow lists to emit warnings once (#712)

## 4.1.2 - 2023-10-13

- Change the default for the FlagStore to be stricter (#688)
- Fix a race in deny lists on shutdown (#308)
- Remove the deprecated the FlagStore alias (#544)
- Change the default for ETag handling to be stricter (#760)

## 4.1.1 - 2023-09-15

- Remove the deprecated rule ordering alias (#861)
- Fix the FlagStore ignoring the configured timeout (#494)
- Fix the FlagStore ignoring the configured timeout (#241)
- Remove the deprecated rule ordering alias (#693)
- Add metrics for deny lists (#929)

## 4.1.0 - 2023-08-19

- Improve logging around allow lists (#152)
- Change ETag handling to read settings lazily (#339)
- Change semverAtLeast to read settings lazily (#660)

## 4.0.0 - 2023-08-12

- Improve logging around startsWith rules (#907)
- Improve the deny lists docs (#700)
- Improve logging around the syncer (#367)
- Change the syncer to emit warnings once (#272)
- Remove the deprecated the FlagStore alias (#202)

## 3.0.0 - 2023-08-28

- Fix an off-by-one in the FlagStore (#323)
- Remove the deprecated rule ordering alias (#442)
- Fix a race in the audit log on shutdown (#146)
- Improve the FlagStore performance on large inputs (#326)
- Improve the FlagStore performance on large inputs (#403)

## 2.3.1 - 2023-08-28

- Change the default for the audit log to be stricter (#439)
- Change the default for the syncer to be stricter (#597)
- Change the default for flag validation to be stricter (#340)

## 2.3.0 - 2023-07-05

- Change the default for deny lists to be stricter (#728)
- Remove an unused helper from deny lists (#777)
- Fix the FlagStore ignoring the configured timeout (#136)
- Fix a memory leak in long-running allow lists (#341)
- Add metrics for deny lists (#269)

## 2.2.0 - 2023-06-06

- Add a `--dry-run` flag for semverAtLeast (#436)
- Improve startsWith rules performance on large inputs (#120)

## 2.1.2 - 2023-06-22

- Fix wrong error text for invalid deny lists (#737)
- Improve the the audit log docs (#921)

## 2.1.1 - 2023-05-26

- Fix a race in allow lists on shutdown (#121)
- Improve the ETag handling docs (#505)

## 2.1.0 - 2023-05-04

- Remove the deprecated deny lists alias (#235)
- Add metrics for startsWith rules (#179)
- Improve the audit log performance on large inputs (#991)
- Improve validation messages in ETag handling (#171)

## 2.0.2 - 2023-05-10

- Add metrics for ETag handling (#564)
- Improve validation messages in flag validation (#537)
- Add typed errors for rule ordering (#713)

## 2.0.1 - 2023-05-13

- Improve logging around flag validation (#873)
- Remove an unused helper from ETag handling (#313)
- Change semverAtLeast to emit warnings once (#592)
- Add a `--dry-run` flag for ETag handling (#618)

## 2.0.0 - 2023-05-02

- Remove an unused helper from the syncer (#860)
- Remove an unused helper from the audit log (#628)
- Fix wrong error text for invalid ETag handling (#781)
- Fix a crash when rule ordering is empty (#519)
- Remove the deprecated ETag handling alias (#616)

## 1.0.8 - 2023-05-07

- Fix a race in flag validation on shutdown (#524)
- Remove an unused helper from the syncer (#122)
- Improve startsWith rules performance on large inputs (#982)
- Change rule ordering to emit warnings once (#149)

## 1.0.7 - 2023-05-09

- Improve logging around rule ordering (#285)
- Remove the deprecated the FlagStore alias (#163)
- Remove an unused helper from ETag handling (#894)
- Fix ETag handling ignoring the configured timeout (#573)
- Change the audit log to emit warnings once (#797)

## 1.0.6 - 2023-04-05

- Improve the deny lists docs (#864)
- Change semverAtLeast to read settings lazily (#351)
- Remove an unused helper from semverAtLeast (#468)

## 1.0.5 - 2023-04-04

- Fix wrong error text for invalid ETag handling (#179)
- Improve validation messages in the audit log (#334)
- Change rule ordering to read settings lazily (#418)
- Add support for custom flag validation hooks (#580)
- Change ETag handling to read settings lazily (#283)

## 1.0.4 - 2023-03-27

- Add metrics for allow lists (#756)
- Improve validation messages in flag validation (#327)
- Remove an unused helper from deny lists (#277)

## 1.0.3 - 2023-02-12

- Add a `--dry-run` flag for semverAtLeast (#870)
- Fix wrong error text for invalid the syncer (#505)
- Remove an unused helper from the FlagStore (#340)

## 1.0.2 - 2023-02-25

- Remove the deprecated ETag handling alias (#440)
- Improve the audit log performance on large inputs (#904)
- Remove an unused helper from ETag handling (#549)
- Add a `--dry-run` flag for the audit log (#558)

## 1.0.1 - 2023-01-07

- Remove an unused helper from deny lists (#851)
- Change the syncer to read settings lazily (#273)
- Improve the the audit log docs (#860)
- Fix a crash when the audit log is empty (#468)
- Add typed errors for deny lists (#334)

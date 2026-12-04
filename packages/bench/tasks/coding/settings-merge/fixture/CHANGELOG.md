# Changelog

All notable changes to settler are listed here.

## 3.0.0 - 2024-11-07

- Change the default for logging settings to be stricter (#215)
- Improve logging around env parsing (#425)
- Improve the CLI performance on large inputs (#720)

## 2.5.6 - 2024-10-18

- Fix a crash when the CLI is empty (#785)
- Change the CLI to read settings lazily (#819)
- Add support for custom secret resolution hooks (#918)
- Remove the deprecated secret resolution alias (#417)
- Add typed errors for layer caching (#594)

## 2.5.5 - 2024-10-25

- Remove an unused helper from secret resolution (#252)
- Remove the deprecated the staging config alias (#792)

## 2.5.4 - 2024-10-07

- Add a `--dry-run` flag for the staging config (#847)
- Change the default for the CLI to be stricter (#280)
- Change logging settings to emit warnings once (#438)

## 2.5.3 - 2024-10-12

- Change secret resolution to emit warnings once (#273)
- Change logging settings to emit warnings once (#956)

## 2.5.2 - 2024-10-19

- Add a JSON reporter for JSON values in env vars (#177)
- Add metrics for masking (#990)
- Add typed errors for env parsing (#803)
- Remove the deprecated masking alias (#954)

## 2.5.1 - 2024-10-13

- Improve JSON values in env vars performance on large inputs (#689)
- Fix a race in masking on shutdown (#660)
- Change the default for env parsing to be stricter (#303)
- Add typed errors for secret resolution (#600)
- Add a `--dry-run` flag for env parsing (#633)

## 2.5.0 - 2024-10-18

- Add a `--dry-run` flag for layer caching (#850)
- Add a `--dry-run` flag for schema validation (#641)
- Fix a memory leak in long-running masking (#693)
- Change the default for env parsing to be stricter (#450)

## 2.4.0 - 2024-10-19

- Add support for custom JSON values in env vars hooks (#630)
- Add a `--dry-run` flag for JSON values in env vars (#124)
- Improve logging around layer caching (#340)
- Improve the CLI performance on large inputs (#798)

## 2.3.0 - 2024-09-28

- Add support for custom layer caching hooks (#128)
- Add a JSON reporter for pool settings (#785)

## 2.2.2 - 2024-08-19

- Fix a crash when secret resolution is empty (#911)
- Change the default for JSON values in env vars to be stricter (#328)
- Improve logging around schema validation (#963)
- Remove the deprecated schema validation alias (#628)

## 2.2.1 - 2024-08-21

- Improve the the staging config docs (#170)
- Change the default for the staging config to be stricter (#818)
- Fix wrong error text for invalid layer caching (#140)

## 2.2.0 - 2024-07-01

- Fix a race in JSON values in env vars on shutdown (#834)
- Remove an unused helper from schema validation (#816)
- Add metrics for schema validation (#276)

## 2.1.2 - 2024-07-01

- Add typed errors for pool settings (#613)
- Remove the deprecated JSON values in env vars alias (#826)
- Remove the deprecated layer caching alias (#803)
- Add support for custom schema validation hooks (#981)

## 2.1.1 - 2024-07-25

- Improve validation messages in schema validation (#605)
- Remove the deprecated schema validation alias (#207)
- Fix a memory leak in long-running JSON values in env vars (#921)

## 2.1.0 - 2024-06-25

- Improve the JSON values in env vars docs (#331)
- Remove an unused helper from masking (#392)
- Remove the deprecated JSON values in env vars alias (#776)
- Add a JSON reporter for secret resolution (#210)

## 2.0.0 - 2024-06-11

- Add typed errors for masking (#748)
- Add typed errors for JSON values in env vars (#753)

## 1.4.9 - 2024-06-10

- Add typed errors for the CLI (#611)
- Change the staging config to read settings lazily (#275)
- Improve the env parsing docs (#283)

## 1.4.8 - 2024-05-08

- Add a `--dry-run` flag for the CLI (#672)
- Add a `--dry-run` flag for the staging config (#720)

## 1.4.7 - 2024-04-04

- Add typed errors for masking (#641)
- Add metrics for logging settings (#641)

## 1.4.6 - 2024-03-06

- Remove an unused helper from schema validation (#857)
- Change the CLI to emit warnings once (#155)

## 1.4.5 - 2024-03-16

- Add a `--dry-run` flag for the staging config (#497)
- Fix wrong error text for invalid pool settings (#199)
- Remove an unused helper from secret resolution (#378)

## 1.4.4 - 2024-02-10

- Add support for custom the CLI hooks (#779)
- Change masking to read settings lazily (#530)
- Remove the deprecated secret resolution alias (#643)
- Fix a memory leak in long-running secret resolution (#601)
- Improve the the staging config docs (#738)

## 1.4.3 - 2024-02-12

- Fix a crash when JSON values in env vars is empty (#462)
- Fix a crash when schema validation is empty (#489)
- Add a JSON reporter for the staging config (#955)
- Fix wrong error text for invalid the CLI (#804)
- Change the default for masking to be stricter (#941)

## 1.4.2 - 2024-01-13

- Improve the pool settings docs (#893)
- Change the default for pool settings to be stricter (#970)
- Fix a memory leak in long-running the staging config (#409)

## 1.4.1 - 2023-12-20

- Change the default for the staging config to be stricter (#298)
- Improve logging around secret resolution (#437)
- Fix a race in schema validation on shutdown (#638)

## 1.4.0 - 2023-11-10

- Add support for custom JSON values in env vars hooks (#488)
- Add a `--dry-run` flag for layer caching (#345)
- Improve logging around JSON values in env vars (#580)

## 1.3.1 - 2023-10-05

- Add a `--dry-run` flag for env parsing (#141)
- Change pool settings to emit warnings once (#829)
- Remove the deprecated pool settings alias (#381)
- Change the CLI to emit warnings once (#161)
- Fix a memory leak in long-running masking (#643)

## 1.3.0 - 2023-10-24

- Change the CLI to read settings lazily (#293)
- Remove the deprecated logging settings alias (#207)
- Remove the deprecated logging settings alias (#440)

## 1.2.3 - 2023-09-03

- Change JSON values in env vars to read settings lazily (#371)
- Fix a race in schema validation on shutdown (#321)
- Remove the deprecated env parsing alias (#851)

## 1.2.2 - 2023-08-16

- Fix masking ignoring the configured timeout (#753)
- Fix env parsing ignoring the configured timeout (#917)

## 1.2.1 - 2023-08-07

- Change pool settings to read settings lazily (#113)
- Change the staging config to emit warnings once (#380)

## 1.2.0 - 2023-07-15

- Improve the masking docs (#346)
- Change the default for schema validation to be stricter (#404)
- Fix a crash when schema validation is empty (#692)
- Improve validation messages in the staging config (#782)

## 1.1.0 - 2023-07-03

- Add typed errors for env parsing (#450)
- Fix a crash when layer caching is empty (#558)
- Add support for custom layer caching hooks (#778)

## 1.0.8 - 2023-06-28

- Remove an unused helper from secret resolution (#344)
- Improve logging around the staging config (#665)
- Remove an unused helper from logging settings (#442)
- Fix a race in the CLI on shutdown (#453)
- Improve validation messages in JSON values in env vars (#753)

## 1.0.7 - 2023-05-12

- Fix a race in schema validation on shutdown (#795)
- Improve the env parsing docs (#257)
- Improve logging around the staging config (#535)
- Fix a race in logging settings on shutdown (#350)
- Fix a memory leak in long-running masking (#280)

## 1.0.6 - 2023-04-15

- Add support for custom schema validation hooks (#557)
- Add typed errors for env parsing (#419)
- Improve JSON values in env vars performance on large inputs (#161)

## 1.0.5 - 2023-04-28

- Remove the deprecated secret resolution alias (#167)
- Fix a race in pool settings on shutdown (#647)
- Change env parsing to emit warnings once (#822)

## 1.0.4 - 2023-04-01

- Remove the deprecated the CLI alias (#542)
- Add a `--dry-run` flag for masking (#881)
- Add metrics for JSON values in env vars (#768)
- Remove the deprecated the staging config alias (#610)

## 1.0.3 - 2023-03-22

- Improve validation messages in JSON values in env vars (#334)
- Change the default for env parsing to be stricter (#862)
- Change the default for secret resolution to be stricter (#321)
- Remove an unused helper from env parsing (#914)

## 1.0.2 - 2023-02-12

- Change layer caching to read settings lazily (#752)
- Change JSON values in env vars to read settings lazily (#164)
- Change the default for the staging config to be stricter (#316)

## 1.0.1 - 2023-01-07

- Change secret resolution to emit warnings once (#615)
- Add typed errors for pool settings (#395)
- Change the default for schema validation to be stricter (#548)
- Fix an off-by-one in masking (#264)

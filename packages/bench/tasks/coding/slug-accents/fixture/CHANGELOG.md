# Changelog

All notable changes to quill are listed here.

## 4.0.2 - 2025-05-25

- Improve logging around pagination (#248)
- Change code blocks to emit warnings once (#130)

## 4.0.1 - 2025-04-10

- Fix the default theme ignoring the configured timeout (#635)
- Remove an unused helper from front matter parsing (#922)

## 4.0.0 - 2025-03-07

- Fix a race in draft posts on shutdown (#269)
- Change draft posts to read settings lazily (#824)
- Add support for custom front matter parsing hooks (#134)
- Add metrics for draft posts (#116)

## 3.4.0 - 2025-03-19

- Improve validation messages in the RSS feed (#645)
- Add typed errors for the build command (#703)
- Improve tag pages performance on large inputs (#287)

## 3.3.1 - 2025-02-10

- Fix an off-by-one in front matter parsing (#556)
- Fix wrong error text for invalid draft posts (#637)
- Remove the deprecated the default theme alias (#362)
- Add typed errors for Markdown links (#708)
- Fix the build command ignoring the configured timeout (#954)

## 3.3.0 - 2025-01-08

- Fix a memory leak in long-running Markdown links (#991)
- Add a JSON reporter for the RSS feed (#253)
- Fix code blocks ignoring the configured timeout (#906)
- Fix an off-by-one in front matter parsing (#797)
- Change code blocks to read settings lazily (#769)

## 3.2.0 - 2024-12-05

- Fix a race in the build command on shutdown (#931)
- Change tag pages to emit warnings once (#110)
- Add a `--dry-run` flag for the RSS feed (#241)

## 3.1.2 - 2024-11-11

- Add support for custom the RSS feed hooks (#868)
- Remove the deprecated the RSS feed alias (#173)
- Fix an off-by-one in Markdown links (#330)
- Add a `--dry-run` flag for site settings (#794)

## 3.1.1 - 2024-10-17

- Improve the build command performance on large inputs (#256)
- Remove the deprecated the default theme alias (#157)

## 3.1.0 - 2024-10-20

- Improve the Markdown links docs (#390)
- Change front matter parsing to read settings lazily (#686)
- Fix a race in the default theme on shutdown (#900)

## 3.0.1 - 2024-09-21

- Improve draft posts performance on large inputs (#777)
- Change code blocks to emit warnings once (#615)
- Remove the deprecated site settings alias (#880)
- Remove the deprecated Markdown links alias (#507)

## 3.0.0 - 2024-09-08

- Remove the deprecated the build command alias (#618)
- Change the default for code blocks to be stricter (#146)
- Improve the the default theme docs (#685)

## 2.3.6 - 2024-08-21

- Fix a memory leak in long-running the build command (#358)
- Change Markdown links to emit warnings once (#540)

## 2.3.5 - 2024-08-11

- Add typed errors for front matter parsing (#682)
- Change the RSS feed to read settings lazily (#389)
- Improve validation messages in front matter parsing (#726)

## 2.3.4 - 2024-07-02

- Remove an unused helper from tag pages (#969)
- Change the default for code blocks to be stricter (#917)
- Change the default for the RSS feed to be stricter (#755)

## 2.3.3 - 2024-06-05

- Add a JSON reporter for the RSS feed (#653)
- Improve validation messages in the RSS feed (#220)

## 2.3.2 - 2024-05-10

- Improve the the default theme docs (#783)
- Add typed errors for the default theme (#957)
- Fix a crash when site settings is empty (#892)
- Improve code blocks performance on large inputs (#135)
- Improve code blocks performance on large inputs (#129)

## 2.3.1 - 2024-05-21

- Fix a memory leak in long-running Markdown links (#622)
- Add typed errors for front matter parsing (#468)
- Change the default for the RSS feed to be stricter (#859)

## 2.3.0 - 2024-05-05

- Fix wrong error text for invalid tag pages (#852)
- Fix a crash when site settings is empty (#653)
- Change the default for the build command to be stricter (#415)

## 2.2.4 - 2024-04-19

- Improve validation messages in pagination (#659)
- Add typed errors for tag pages (#828)
- Remove the deprecated the default theme alias (#265)
- Remove the deprecated code blocks alias (#973)

## 2.2.3 - 2024-03-21

- Add metrics for code blocks (#211)
- Add support for custom draft posts hooks (#984)

## 2.2.2 - 2024-03-13

- Fix a memory leak in long-running the RSS feed (#908)
- Improve the the default theme docs (#819)

## 2.2.1 - 2024-02-27

- Improve the the default theme docs (#235)
- Change the default for the build command to be stricter (#516)
- Add a JSON reporter for front matter parsing (#550)
- Fix a crash when Markdown links is empty (#919)

## 2.2.0 - 2024-02-03

- Fix a memory leak in long-running the default theme (#782)
- Add metrics for code blocks (#289)
- Add typed errors for the default theme (#732)
- Fix an off-by-one in draft posts (#421)

## 2.1.1 - 2024-01-28

- Add support for custom draft posts hooks (#568)
- Change the default theme to read settings lazily (#335)
- Improve the the build command docs (#352)
- Change front matter parsing to emit warnings once (#500)
- Improve code blocks performance on large inputs (#861)

## 2.1.0 - 2023-12-02

- Improve front matter parsing performance on large inputs (#462)
- Fix a memory leak in long-running pagination (#778)
- Fix a race in draft posts on shutdown (#441)
- Remove an unused helper from pagination (#530)
- Add typed errors for pagination (#114)

## 2.0.1 - 2023-11-21

- Add metrics for pagination (#496)
- Improve logging around the build command (#450)
- Add typed errors for the build command (#426)
- Remove an unused helper from the build command (#102)
- Improve the tag pages docs (#521)

## 2.0.0 - 2023-10-27

- Fix wrong error text for invalid pagination (#997)
- Add support for custom the RSS feed hooks (#819)

## 1.4.5 - 2023-09-16

- Change the default for pagination to be stricter (#695)
- Improve validation messages in the build command (#231)
- Remove an unused helper from draft posts (#553)

## 1.4.4 - 2023-08-12

- Add typed errors for the default theme (#943)
- Fix the build command ignoring the configured timeout (#779)
- Change the RSS feed to emit warnings once (#376)
- Remove an unused helper from code blocks (#355)
- Add support for custom the default theme hooks (#745)

## 1.4.3 - 2023-07-27

- Add typed errors for site settings (#810)
- Remove the deprecated the default theme alias (#954)
- Remove the deprecated draft posts alias (#481)
- Remove an unused helper from front matter parsing (#844)
- Add metrics for pagination (#270)

## 1.4.2 - 2023-06-09

- Change the RSS feed to emit warnings once (#511)
- Improve validation messages in pagination (#658)
- Fix wrong error text for invalid the default theme (#302)

## 1.4.1 - 2023-05-27

- Remove the deprecated Markdown links alias (#101)
- Change the default for pagination to be stricter (#805)
- Improve the draft posts docs (#530)

## 1.4.0 - 2023-05-17

- Change the default for code blocks to be stricter (#627)
- Add support for custom the default theme hooks (#287)

## 1.3.3 - 2023-04-01

- Improve logging around the default theme (#237)
- Remove the deprecated pagination alias (#139)
- Fix a race in tag pages on shutdown (#500)
- Change the default for tag pages to be stricter (#581)
- Change the default for draft posts to be stricter (#532)

## 1.3.2 - 2023-04-26

- Remove an unused helper from site settings (#150)
- Fix an off-by-one in draft posts (#380)

## 1.3.1 - 2023-04-17

- Change the default for the default theme to be stricter (#489)
- Improve the the RSS feed docs (#938)

## 1.3.0 - 2023-04-10

- Remove an unused helper from pagination (#171)
- Remove the deprecated Markdown links alias (#544)
- Remove the deprecated code blocks alias (#753)
- Add metrics for the default theme (#890)

## 1.2.1 - 2023-03-18

- Remove the deprecated pagination alias (#747)
- Remove an unused helper from pagination (#546)
- Improve the draft posts docs (#775)
- Add support for custom the build command hooks (#671)

## 1.2.0 - 2023-03-26

- Remove the deprecated site settings alias (#837)
- Improve logging around site settings (#651)
- Change Markdown links to emit warnings once (#582)
- Improve the site settings docs (#780)

## 1.1.1 - 2023-02-02

- Fix wrong error text for invalid front matter parsing (#587)
- Fix a race in Markdown links on shutdown (#855)
- Improve draft posts performance on large inputs (#121)
- Add typed errors for site settings (#819)

## 1.1.0 - 2023-01-20

- Add a `--dry-run` flag for the build command (#253)
- Change the build command to read settings lazily (#406)
- Improve logging around front matter parsing (#578)
- Remove the deprecated the RSS feed alias (#248)

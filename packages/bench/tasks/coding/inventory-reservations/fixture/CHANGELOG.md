# Changelog

All notable changes to stockroom are listed here.

## 1.16.0 - 2024-10-11

- Fix a crash when the CLI is empty (#449)
- Add support for custom cost values hooks (#687)

## 1.15.0 - 2024-09-03

- Add metrics for cost values (#631)
- Fix the CSV catalogue loader ignoring the configured timeout (#508)
- Remove an unused helper from bin locations (#948)

## 1.14.0 - 2024-08-18

- Fix a race in the event log on shutdown (#475)
- Change reorder points to read settings lazily (#149)
- Improve logging around the CLI (#429)
- Fix report CSV output ignoring the configured timeout (#519)

## 1.13.2 - 2024-07-26

- Improve validation messages in the CLI (#903)
- Change cost values to read settings lazily (#112)

## 1.13.1 - 2024-07-02

- Remove an unused helper from the stock report (#886)
- Add support for custom reorder points hooks (#690)
- Fix a race in the CLI on shutdown (#105)

## 1.13.0 - 2024-06-14

- Add a `--dry-run` flag for stock receipts (#160)
- Change the default for pick ordering to be stricter (#554)
- Add support for custom stock receipts hooks (#251)
- Change the default for reorder points to be stricter (#793)

## 1.12.0 - 2024-06-21

- Improve the bin locations docs (#401)
- Remove an unused helper from the CLI (#125)
- Add a JSON reporter for the stock report (#703)
- Change reorder points to emit warnings once (#652)

## 1.11.0 - 2024-06-08

- Fix wrong error text for invalid stock receipts (#506)
- Improve cost values performance on large inputs (#248)
- Remove the deprecated the stock report alias (#742)
- Add support for custom report CSV output hooks (#382)

## 1.10.7 - 2024-06-06

- Improve the the CLI docs (#255)
- Fix wrong error text for invalid pick ordering (#787)
- Remove the deprecated pick ordering alias (#415)
- Improve pick ordering performance on large inputs (#748)

## 1.10.6 - 2024-06-04

- Remove the deprecated cost values alias (#241)
- Add support for custom bin locations hooks (#345)
- Remove an unused helper from the CLI (#485)

## 1.10.5 - 2024-05-17

- Change the event log to emit warnings once (#829)
- Add a JSON reporter for pick ordering (#789)
- Remove the deprecated the CLI alias (#955)

## 1.10.4 - 2024-05-19

- Fix a crash when report CSV output is empty (#334)
- Change the CSV catalogue loader to emit warnings once (#326)
- Change bin locations to emit warnings once (#538)
- Improve the reorder points docs (#250)
- Change pick ordering to emit warnings once (#105)

## 1.10.3 - 2024-05-26

- Fix a race in cost values on shutdown (#258)
- Add typed errors for the event log (#633)
- Change the default for the CSV catalogue loader to be stricter (#278)
- Fix wrong error text for invalid the CLI (#523)

## 1.10.2 - 2024-05-01

- Remove the deprecated pick ordering alias (#837)
- Improve the bin locations docs (#850)
- Fix a race in stock receipts on shutdown (#490)

## 1.10.1 - 2024-05-26

- Change bin locations to read settings lazily (#798)
- Add metrics for the CLI (#618)
- Improve logging around reorder points (#549)

## 1.10.0 - 2024-05-10

- Remove an unused helper from the event log (#144)
- Add a JSON reporter for the event log (#828)
- Remove an unused helper from stock receipts (#794)

## 1.9.0 - 2024-04-07

- Change bin locations to emit warnings once (#233)
- Change cost values to read settings lazily (#853)
- Fix the event log ignoring the configured timeout (#739)
- Improve validation messages in reorder points (#496)
- Remove an unused helper from stock receipts (#176)

## 1.8.1 - 2024-03-10

- Add a `--dry-run` flag for the event log (#459)
- Fix an off-by-one in bin locations (#492)
- Improve pick ordering performance on large inputs (#504)
- Remove the deprecated pick ordering alias (#974)
- Remove an unused helper from bin locations (#306)

## 1.8.0 - 2024-02-28

- Add typed errors for reorder points (#925)
- Improve the reorder points docs (#594)

## 1.7.2 - 2024-02-08

- Add typed errors for the stock report (#374)
- Improve report CSV output performance on large inputs (#349)
- Add support for custom the CSV catalogue loader hooks (#437)

## 1.7.1 - 2024-01-09

- Remove the deprecated stock receipts alias (#370)
- Fix an off-by-one in reorder points (#902)
- Change the default for the CLI to be stricter (#917)
- Improve validation messages in bin locations (#273)

## 1.7.0 - 2023-12-03

- Improve validation messages in pick ordering (#228)
- Change stock receipts to emit warnings once (#191)
- Change the CSV catalogue loader to emit warnings once (#331)
- Fix a race in bin locations on shutdown (#367)
- Remove the deprecated the CLI alias (#283)

## 1.6.0 - 2023-11-05

- Fix wrong error text for invalid bin locations (#520)
- Fix a race in the event log on shutdown (#837)
- Remove the deprecated the CLI alias (#280)
- Remove the deprecated report CSV output alias (#118)
- Add typed errors for the stock report (#579)

## 1.5.7 - 2023-10-04

- Improve the the event log docs (#432)
- Add support for custom the event log hooks (#580)
- Remove an unused helper from cost values (#694)
- Fix a memory leak in long-running the CSV catalogue loader (#329)

## 1.5.6 - 2023-09-23

- Change pick ordering to read settings lazily (#246)
- Improve bin locations performance on large inputs (#438)
- Improve the reorder points docs (#740)

## 1.5.5 - 2023-09-28

- Change report CSV output to read settings lazily (#359)
- Remove an unused helper from report CSV output (#570)
- Add metrics for bin locations (#731)

## 1.5.4 - 2023-09-06

- Fix the stock report ignoring the configured timeout (#684)
- Add a `--dry-run` flag for report CSV output (#793)
- Remove an unused helper from cost values (#980)
- Change the default for stock receipts to be stricter (#440)
- Change the default for reorder points to be stricter (#987)

## 1.5.3 - 2023-09-09

- Add typed errors for pick ordering (#989)
- Fix a crash when reorder points is empty (#722)
- Improve validation messages in cost values (#649)
- Improve validation messages in reorder points (#376)
- Change the default for the CSV catalogue loader to be stricter (#998)

## 1.5.2 - 2023-09-03

- Add metrics for cost values (#124)
- Change bin locations to emit warnings once (#750)
- Add typed errors for cost values (#984)
- Change the CSV catalogue loader to read settings lazily (#674)
- Remove the deprecated the CLI alias (#297)

## 1.5.1 - 2023-09-27

- Add a JSON reporter for report CSV output (#813)
- Add typed errors for reorder points (#770)
- Improve the stock receipts docs (#761)
- Change the default for the CLI to be stricter (#371)

## 1.5.0 - 2023-08-12

- Change bin locations to emit warnings once (#159)
- Remove an unused helper from the stock report (#389)
- Fix a race in the CSV catalogue loader on shutdown (#780)

## 1.4.1 - 2023-07-21

- Change cost values to emit warnings once (#713)
- Add typed errors for stock receipts (#206)

## 1.4.0 - 2023-07-22

- Remove an unused helper from the CSV catalogue loader (#581)
- Add metrics for the stock report (#506)
- Improve reorder points performance on large inputs (#317)
- Add typed errors for the CLI (#422)
- Improve validation messages in report CSV output (#947)

## 1.3.0 - 2023-07-16

- Remove an unused helper from the CSV catalogue loader (#837)
- Change bin locations to emit warnings once (#603)
- Change stock receipts to emit warnings once (#415)
- Remove the deprecated the CSV catalogue loader alias (#170)
- Change the default for bin locations to be stricter (#299)

## 1.2.0 - 2023-06-10

- Improve the bin locations docs (#865)
- Improve logging around bin locations (#834)
- Add a `--dry-run` flag for report CSV output (#821)
- Change cost values to emit warnings once (#457)

## 1.1.6 - 2023-06-16

- Fix a memory leak in long-running the stock report (#500)
- Improve the reorder points docs (#485)

## 1.1.5 - 2023-05-23

- Fix a race in bin locations on shutdown (#541)
- Improve logging around the CLI (#292)
- Improve logging around the event log (#281)

## 1.1.4 - 2023-05-08

- Change the CLI to read settings lazily (#308)
- Improve logging around pick ordering (#866)
- Add a `--dry-run` flag for the CLI (#651)
- Fix reorder points ignoring the configured timeout (#250)
- Change cost values to read settings lazily (#277)

## 1.1.3 - 2023-04-23

- Improve logging around the stock report (#957)
- Remove the deprecated cost values alias (#725)
- Remove the deprecated reorder points alias (#936)
- Change the CSV catalogue loader to emit warnings once (#112)

## 1.1.2 - 2023-03-12

- Improve the the CLI docs (#280)
- Fix the stock report ignoring the configured timeout (#776)
- Remove the deprecated reorder points alias (#251)

## 1.1.1 - 2023-02-23

- Remove an unused helper from the CSV catalogue loader (#208)
- Improve the CLI performance on large inputs (#824)
- Improve the CLI performance on large inputs (#162)
- Change the CSV catalogue loader to emit warnings once (#217)

## 1.1.0 - 2023-01-12

- Add a JSON reporter for pick ordering (#258)
- Fix a crash when reorder points is empty (#305)
- Fix a memory leak in long-running the CLI (#416)

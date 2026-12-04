# Changelog

All notable changes to tabula are listed here.

## 5.3.0 - 2025-04-21

- Add support for custom schema lookup hooks (#129)
- Fix a race in the customer schema on shutdown (#440)
- Remove the deprecated schema lookup alias (#286)

## 5.2.0 - 2025-04-07

- Improve logging around number coercion (#203)
- Change the default for number coercion to be stricter (#766)

## 5.1.1 - 2025-03-27

- Remove the deprecated the importer alias (#325)
- Improve validation messages in boolean coercion (#589)
- Change the default for the customer schema to be stricter (#583)

## 5.1.0 - 2025-02-14

- Add typed errors for the CLI (#527)
- Remove the deprecated number coercion alias (#600)

## 5.0.1 - 2025-01-12

- Improve schema lookup performance on large inputs (#552)
- Add a `--dry-run` flag for the report formatter (#407)
- Add a JSON reporter for the customer schema (#255)
- Add support for custom date coercion hooks (#733)

## 5.0.0 - 2024-12-19

- Add typed errors for date coercion (#227)
- Improve schema lookup performance on large inputs (#273)

## 4.2.2 - 2024-12-20

- Improve the schema lookup docs (#484)
- Remove an unused helper from schema lookup (#896)
- Fix a race in the importer on shutdown (#444)
- Improve date coercion performance on large inputs (#208)
- Add metrics for the order schema (#417)

## 4.2.1 - 2024-11-03

- Fix the customer schema ignoring the configured timeout (#859)
- Improve the customer schema performance on large inputs (#693)
- Remove an unused helper from the CLI (#426)
- Add a JSON reporter for number coercion (#485)

## 4.2.0 - 2024-10-09

- Improve validation messages in the customer schema (#241)
- Fix the order schema ignoring the configured timeout (#106)
- Improve number coercion performance on large inputs (#495)
- Remove an unused helper from schema lookup (#786)

## 4.1.9 - 2024-09-02

- Change the customer schema to read settings lazily (#434)
- Add typed errors for schema lookup (#940)

## 4.1.8 - 2024-09-20

- Improve logging around schema lookup (#398)
- Remove an unused helper from date coercion (#249)

## 4.1.7 - 2024-09-06

- Add typed errors for stringifyCsv (#994)
- Improve the the CLI docs (#738)
- Change the default for the report formatter to be stricter (#400)
- Fix a memory leak in long-running number coercion (#538)

## 4.1.6 - 2024-08-06

- Add a JSON reporter for schema lookup (#889)
- Remove the deprecated stringifyCsv alias (#532)
- Remove the deprecated stringifyCsv alias (#598)

## 4.1.5 - 2024-07-10

- Improve the the report formatter docs (#679)
- Improve validation messages in schema lookup (#144)
- Add a JSON reporter for date coercion (#346)

## 4.1.4 - 2024-06-13

- Fix a memory leak in long-running number coercion (#991)
- Remove the deprecated schema lookup alias (#795)
- Remove an unused helper from the customer schema (#467)
- Fix a crash when schema lookup is empty (#170)

## 4.1.3 - 2024-05-08

- Change the default for stringifyCsv to be stricter (#402)
- Add a `--dry-run` flag for number coercion (#959)
- Fix the order schema ignoring the configured timeout (#414)
- Fix a race in stringifyCsv on shutdown (#898)
- Change the default for stringifyCsv to be stricter (#735)

## 4.1.2 - 2024-04-02

- Improve validation messages in the order schema (#365)
- Change the customer schema to emit warnings once (#449)
- Remove an unused helper from stringifyCsv (#584)
- Improve validation messages in the report formatter (#219)

## 4.1.1 - 2024-03-11

- Remove the deprecated the order schema alias (#579)
- Fix an off-by-one in date coercion (#831)
- Fix wrong error text for invalid date coercion (#963)

## 4.1.0 - 2024-02-02

- Improve stringifyCsv performance on large inputs (#908)
- Add metrics for date coercion (#324)

## 4.0.1 - 2024-01-17

- Change the report formatter to read settings lazily (#981)
- Fix the order schema ignoring the configured timeout (#231)
- Remove an unused helper from schema lookup (#678)
- Add a JSON reporter for schema lookup (#289)

## 4.0.0 - 2024-01-17

- Fix an off-by-one in the CLI (#587)
- Remove an unused helper from date coercion (#257)
- Change number coercion to read settings lazily (#101)

## 3.3.1 - 2023-12-20

- Add a JSON reporter for the customer schema (#531)
- Improve the the customer schema docs (#166)
- Add support for custom schema lookup hooks (#642)
- Change the customer schema to read settings lazily (#272)

## 3.3.0 - 2023-11-12

- Remove the deprecated boolean coercion alias (#515)
- Add a JSON reporter for stringifyCsv (#305)

## 3.2.3 - 2023-11-27

- Fix a race in the order schema on shutdown (#342)
- Fix wrong error text for invalid the order schema (#960)

## 3.2.2 - 2023-10-28

- Improve logging around the report formatter (#570)
- Add a JSON reporter for the CLI (#771)
- Change the default for boolean coercion to be stricter (#197)
- Change the customer schema to emit warnings once (#163)
- Add a `--dry-run` flag for date coercion (#984)

## 3.2.1 - 2023-09-13

- Remove an unused helper from number coercion (#722)
- Remove the deprecated the order schema alias (#676)
- Remove the deprecated the customer schema alias (#433)
- Change stringifyCsv to emit warnings once (#853)
- Remove an unused helper from date coercion (#170)

## 3.2.0 - 2023-08-17

- Fix a memory leak in long-running the customer schema (#354)
- Remove an unused helper from the report formatter (#661)
- Add a JSON reporter for the CLI (#930)

## 3.1.0 - 2023-08-05

- Improve the number coercion docs (#262)
- Add support for custom boolean coercion hooks (#582)

## 3.0.1 - 2023-08-16

- Add support for custom the customer schema hooks (#130)
- Change the customer schema to emit warnings once (#308)
- Fix an off-by-one in boolean coercion (#606)
- Change the default for number coercion to be stricter (#351)

## 3.0.0 - 2023-07-24

- Improve number coercion performance on large inputs (#782)
- Remove an unused helper from date coercion (#332)
- Change the CLI to emit warnings once (#790)

## 2.1.0 - 2023-06-06

- Improve logging around date coercion (#941)
- Remove an unused helper from date coercion (#589)
- Add a `--dry-run` flag for date coercion (#215)

## 2.0.0 - 2023-06-05

- Improve number coercion performance on large inputs (#600)
- Add metrics for boolean coercion (#792)

## 1.3.2 - 2023-06-12

- Improve the date coercion docs (#598)
- Fix number coercion ignoring the configured timeout (#734)
- Remove the deprecated boolean coercion alias (#390)

## 1.3.1 - 2023-06-10

- Improve the order schema performance on large inputs (#366)
- Remove the deprecated number coercion alias (#440)

## 1.3.0 - 2023-05-03

- Fix an off-by-one in the CLI (#821)
- Change the order schema to emit warnings once (#608)
- Improve the the customer schema docs (#712)
- Fix a memory leak in long-running the customer schema (#926)

## 1.2.1 - 2023-04-17

- Improve the report formatter performance on large inputs (#676)
- Fix an off-by-one in the CLI (#510)

## 1.2.0 - 2023-04-19

- Remove an unused helper from the CLI (#585)
- Fix an off-by-one in the order schema (#656)
- Improve logging around boolean coercion (#214)

## 1.1.0 - 2023-03-07

- Add metrics for the CLI (#732)
- Fix wrong error text for invalid number coercion (#207)
- Remove an unused helper from the importer (#764)
- Add a JSON reporter for date coercion (#765)
- Add metrics for stringifyCsv (#130)

## 1.0.4 - 2023-02-03

- Fix a race in stringifyCsv on shutdown (#640)
- Add a `--dry-run` flag for the importer (#323)
- Improve the the CLI docs (#739)

## 1.0.3 - 2023-02-23

- Remove the deprecated the order schema alias (#617)
- Change date coercion to read settings lazily (#107)

## 1.0.2 - 2023-01-05

- Fix a crash when schema lookup is empty (#656)
- Improve validation messages in stringifyCsv (#946)

## 1.0.1 - 2023-01-03

- Improve number coercion performance on large inputs (#799)
- Change the default for the order schema to be stricter (#487)

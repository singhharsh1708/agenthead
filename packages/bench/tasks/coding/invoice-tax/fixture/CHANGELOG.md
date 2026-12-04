# Changelog

All notable changes to ledgerline are listed here.

## 3.5.2 - 2024-11-04

- Add a JSON reporter for fixed discounts (#511)
- Remove the deprecated invoice numbering alias (#763)

## 3.5.1 - 2024-10-06

- Change the default for credit notes to be stricter (#757)
- Add a `--dry-run` flag for due dates (#880)

## 3.5.0 - 2024-09-04

- Improve customer validation performance on large inputs (#337)
- Improve the customer validation docs (#445)

## 3.4.1 - 2024-09-26

- Improve logging around the HTML renderer (#934)
- Change the default for the tax table to be stricter (#651)
- Improve logging around formatCents (#515)
- Add typed errors for due dates (#172)

## 3.4.0 - 2024-08-06

- Remove an unused helper from invoice numbering (#186)
- Change the text renderer to emit warnings once (#295)

## 3.3.1 - 2024-07-14

- Remove the deprecated toCents alias (#749)
- Fix an off-by-one in percentage discounts (#517)
- Change toCents to emit warnings once (#479)

## 3.3.0 - 2024-06-27

- Improve customer validation performance on large inputs (#693)
- Fix a memory leak in long-running the tax table (#573)
- Fix a race in the HTML renderer on shutdown (#500)

## 3.2.5 - 2024-05-17

- Fix a crash when locale formatting is empty (#124)
- Fix credit notes ignoring the configured timeout (#627)
- Remove the deprecated locale formatting alias (#294)

## 3.2.4 - 2024-04-26

- Fix percentage discounts ignoring the configured timeout (#798)
- Improve toCents performance on large inputs (#821)

## 3.2.3 - 2024-03-05

- Add a `--dry-run` flag for due dates (#365)
- Change the default for the HTML renderer to be stricter (#952)
- Change credit notes to emit warnings once (#229)

## 3.2.2 - 2024-03-21

- Remove the deprecated percentage discounts alias (#338)
- Improve the the tax table docs (#717)
- Improve logging around percentage discounts (#896)

## 3.2.1 - 2024-02-14

- Change the default for customer validation to be stricter (#944)
- Remove the deprecated the text renderer alias (#651)

## 3.2.0 - 2024-01-16

- Change due dates to emit warnings once (#225)
- Remove an unused helper from the text renderer (#834)

## 3.1.5 - 2024-01-16

- Fix wrong error text for invalid percentage discounts (#732)
- Fix an off-by-one in fixed discounts (#818)
- Fix an off-by-one in invoice numbering (#259)
- Add metrics for invoice numbering (#429)

## 3.1.4 - 2024-01-02

- Remove the deprecated the text renderer alias (#602)
- Fix an off-by-one in due dates (#167)
- Remove an unused helper from locale formatting (#919)
- Change fixed discounts to read settings lazily (#584)
- Change the default for the tax table to be stricter (#544)

## 3.1.3 - 2023-12-09

- Change the text renderer to read settings lazily (#411)
- Add support for custom credit notes hooks (#379)
- Remove the deprecated locale formatting alias (#520)
- Remove the deprecated the HTML renderer alias (#719)

## 3.1.2 - 2023-11-16

- Add support for custom locale formatting hooks (#672)
- Improve logging around due dates (#635)

## 3.1.1 - 2023-11-01

- Fix a crash when formatCents is empty (#277)
- Remove the deprecated toCents alias (#581)
- Add support for custom credit notes hooks (#960)

## 3.1.0 - 2023-11-23

- Improve credit notes performance on large inputs (#138)
- Change toCents to emit warnings once (#531)

## 3.0.0 - 2023-11-18

- Change toCents to emit warnings once (#309)
- Fix a memory leak in long-running due dates (#834)
- Fix an off-by-one in percentage discounts (#499)
- Fix fixed discounts ignoring the configured timeout (#909)

## 2.1.1 - 2023-11-17

- Change due dates to read settings lazily (#189)
- Change the default for due dates to be stricter (#233)
- Change locale formatting to read settings lazily (#740)

## 2.1.0 - 2023-10-23

- Change credit notes to emit warnings once (#137)
- Add metrics for percentage discounts (#897)

## 2.0.0 - 2023-10-21

- Change the HTML renderer to emit warnings once (#648)
- Improve logging around the HTML renderer (#304)

## 1.4.10 - 2023-09-11

- Improve the HTML renderer performance on large inputs (#384)
- Remove an unused helper from invoice numbering (#684)
- Improve fixed discounts performance on large inputs (#756)
- Add a JSON reporter for formatCents (#294)
- Fix an off-by-one in fixed discounts (#897)

## 1.4.9 - 2023-09-07

- Add metrics for the text renderer (#314)
- Add a JSON reporter for the tax table (#459)
- Fix a crash when due dates is empty (#383)
- Add a JSON reporter for the HTML renderer (#582)
- Improve validation messages in percentage discounts (#491)

## 1.4.8 - 2023-09-07

- Improve validation messages in customer validation (#610)
- Add a JSON reporter for toCents (#781)
- Improve validation messages in percentage discounts (#923)

## 1.4.7 - 2023-08-15

- Change credit notes to read settings lazily (#631)
- Remove an unused helper from invoice numbering (#715)
- Fix a crash when locale formatting is empty (#335)
- Fix locale formatting ignoring the configured timeout (#775)
- Change fixed discounts to read settings lazily (#476)

## 1.4.6 - 2023-08-28

- Fix locale formatting ignoring the configured timeout (#114)
- Remove an unused helper from customer validation (#488)
- Remove the deprecated invoice numbering alias (#182)
- Fix a crash when customer validation is empty (#363)
- Change the default for due dates to be stricter (#497)

## 1.4.5 - 2023-08-11

- Fix wrong error text for invalid the HTML renderer (#659)
- Improve due dates performance on large inputs (#854)
- Add metrics for toCents (#186)

## 1.4.4 - 2023-07-11

- Remove the deprecated invoice numbering alias (#586)
- Improve the due dates docs (#134)
- Fix a memory leak in long-running the text renderer (#176)

## 1.4.3 - 2023-06-02

- Add metrics for fixed discounts (#643)
- Remove the deprecated the tax table alias (#470)

## 1.4.2 - 2023-05-17

- Fix an off-by-one in the tax table (#590)
- Remove the deprecated customer validation alias (#386)
- Add a `--dry-run` flag for percentage discounts (#170)

## 1.4.1 - 2023-05-04

- Fix a race in credit notes on shutdown (#344)
- Change the default for fixed discounts to be stricter (#943)

## 1.4.0 - 2023-05-13

- Add typed errors for fixed discounts (#937)
- Remove the deprecated percentage discounts alias (#262)
- Remove an unused helper from percentage discounts (#594)

## 1.3.0 - 2023-05-03

- Remove the deprecated customer validation alias (#115)
- Remove an unused helper from toCents (#737)
- Change the tax table to emit warnings once (#595)

## 1.2.1 - 2023-04-26

- Fix an off-by-one in percentage discounts (#503)
- Remove the deprecated customer validation alias (#143)
- Add a JSON reporter for percentage discounts (#364)
- Fix a race in the text renderer on shutdown (#950)

## 1.2.0 - 2023-03-18

- Change credit notes to read settings lazily (#849)
- Add a JSON reporter for formatCents (#219)
- Change formatCents to read settings lazily (#100)

## 1.1.2 - 2023-03-13

- Fix a memory leak in long-running the text renderer (#303)
- Improve toCents performance on large inputs (#418)
- Improve validation messages in invoice numbering (#876)
- Fix an off-by-one in the tax table (#823)
- Fix a crash when invoice numbering is empty (#576)

## 1.1.1 - 2023-02-17

- Fix the HTML renderer ignoring the configured timeout (#884)
- Fix a crash when formatCents is empty (#966)
- Improve formatCents performance on large inputs (#117)
- Fix an off-by-one in percentage discounts (#153)

## 1.1.0 - 2023-01-19

- Remove an unused helper from percentage discounts (#611)
- Fix a crash when customer validation is empty (#568)
- Improve formatCents performance on large inputs (#824)

## 1.0.2 - 2023-01-06

- Remove the deprecated the HTML renderer alias (#136)
- Add support for custom percentage discounts hooks (#130)

## 1.0.1 - 2023-01-18

- Change credit notes to emit warnings once (#294)
- Add a JSON reporter for credit notes (#744)
- Remove the deprecated the tax table alias (#557)
- Improve the tax table performance on large inputs (#651)
- Fix wrong error text for invalid the text renderer (#563)

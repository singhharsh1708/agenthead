# Changelog

All notable changes to orderdesk-api are listed here.

## 4.7.7 - 2024-11-19

- Change order statuses to emit warnings once (#625)
- Remove the deprecated the Docker image alias (#525)
- Fix the health check ignoring the configured timeout (#786)
- Remove the deprecated the Docker image alias (#800)

## 4.7.6 - 2024-10-22

- Fix a memory leak in long-running customer search (#131)
- Change the default for the health check to be stricter (#686)
- Remove an unused helper from the health check (#225)
- Change the health check to emit warnings once (#342)

## 4.7.5 - 2024-09-05

- Improve customer search performance on large inputs (#759)
- Fix an off-by-one in the health check (#819)
- Change customer pagination to emit warnings once (#777)
- Fix a memory leak in long-running customer search (#198)
- Improve logging around refund webhooks (#676)

## 4.7.4 - 2024-09-26

- Change the default for customer pagination to be stricter (#554)
- Improve validation messages in customer search (#347)

## 4.7.3 - 2024-08-18

- Add typed errors for customer search (#740)
- Fix wrong error text for invalid the health check (#270)
- Change customer search to emit warnings once (#897)
- Fix wrong error text for invalid customer pagination (#312)

## 4.7.2 - 2024-08-11

- Fix a race in the orders route on shutdown (#480)
- Remove an unused helper from the health check (#148)
- Fix an off-by-one in customer search (#793)
- Change error JSON to emit warnings once (#521)
- Fix wrong error text for invalid parseIntParam (#622)

## 4.7.1 - 2024-08-21

- Change the Docker image to emit warnings once (#730)
- Change the server to read settings lazily (#226)
- Fix the health check ignoring the configured timeout (#116)
- Change the server to emit warnings once (#128)
- Remove the deprecated customer search alias (#915)

## 4.7.0 - 2024-08-20

- Improve the the health check docs (#814)
- Improve logging around customer pagination (#487)
- Improve order statuses performance on large inputs (#157)
- Add metrics for refund webhooks (#914)

## 4.6.4 - 2024-08-21

- Remove the deprecated customer search alias (#752)
- Remove an unused helper from error JSON (#421)
- Fix a memory leak in long-running customer search (#309)
- Improve validation messages in error JSON (#762)

## 4.6.3 - 2024-08-23

- Change the default for parseIntParam to be stricter (#559)
- Add typed errors for parseIntParam (#119)
- Improve logging around the health check (#627)
- Improve the Docker image performance on large inputs (#967)

## 4.6.2 - 2024-08-02

- Improve order statuses performance on large inputs (#652)
- Remove an unused helper from the Docker image (#504)
- Add typed errors for error JSON (#521)

## 4.6.1 - 2024-07-08

- Fix a memory leak in long-running customer pagination (#473)
- Change error JSON to emit warnings once (#359)
- Add a JSON reporter for the Docker image (#379)

## 4.6.0 - 2024-06-04

- Fix a crash when customer pagination is empty (#914)
- Fix a crash when customer pagination is empty (#454)

## 4.5.1 - 2024-05-20

- Change the default for the health check to be stricter (#140)
- Improve error JSON performance on large inputs (#478)
- Improve the the server docs (#378)

## 4.5.0 - 2024-04-10

- Fix an off-by-one in customer search (#802)
- Change the orders route to read settings lazily (#642)
- Improve logging around the health check (#111)
- Add metrics for the orders route (#501)

## 4.4.1 - 2024-04-05

- Add metrics for error JSON (#613)
- Remove an unused helper from order statuses (#610)
- Improve validation messages in refund webhooks (#929)
- Change the default for the health check to be stricter (#174)

## 4.4.0 - 2024-04-11

- Add typed errors for customer search (#345)
- Fix wrong error text for invalid error JSON (#496)
- Add metrics for the health check (#222)

## 4.3.2 - 2024-04-27

- Add support for custom the orders route hooks (#567)
- Fix the Docker image ignoring the configured timeout (#314)
- Change the default for refund webhooks to be stricter (#848)
- Add typed errors for parseIntParam (#238)
- Add typed errors for parseIntParam (#974)

## 4.3.1 - 2024-04-03

- Change parseIntParam to emit warnings once (#710)
- Add a `--dry-run` flag for the server (#463)

## 4.3.0 - 2024-03-08

- Change the default for the health check to be stricter (#554)
- Improve validation messages in parseIntParam (#889)
- Remove an unused helper from parseIntParam (#785)

## 4.2.1 - 2024-02-09

- Fix refund webhooks ignoring the configured timeout (#549)
- Remove the deprecated the Docker image alias (#185)
- Improve the customer search docs (#812)
- Change the health check to read settings lazily (#877)
- Remove the deprecated the health check alias (#772)

## 4.2.0 - 2024-01-04

- Change the orders route to emit warnings once (#855)
- Fix a memory leak in long-running error JSON (#101)

## 4.1.0 - 2023-12-24

- Fix a memory leak in long-running customer search (#911)
- Add a JSON reporter for the server (#299)
- Add a `--dry-run` flag for the server (#102)
- Remove the deprecated customer pagination alias (#184)
- Add a `--dry-run` flag for parseIntParam (#114)

## 4.0.4 - 2023-12-02

- Fix an off-by-one in parseIntParam (#137)
- Add metrics for customer search (#839)

## 4.0.3 - 2023-12-15

- Change error JSON to read settings lazily (#823)
- Remove the deprecated parseIntParam alias (#674)

## 4.0.2 - 2023-12-10

- Fix a race in order statuses on shutdown (#378)
- Fix a race in customer search on shutdown (#717)

## 4.0.1 - 2023-11-15

- Change customer search to emit warnings once (#680)
- Improve logging around the Docker image (#101)

## 4.0.0 - 2023-10-18

- Remove an unused helper from error JSON (#854)
- Remove an unused helper from parseIntParam (#426)
- Improve the order statuses docs (#527)
- Remove the deprecated the server alias (#164)
- Remove an unused helper from the health check (#316)

## 3.0.1 - 2023-09-28

- Add metrics for parseIntParam (#666)
- Improve customer pagination performance on large inputs (#544)
- Add a JSON reporter for customer search (#727)
- Remove an unused helper from the orders route (#488)

## 3.0.0 - 2023-09-06

- Improve logging around the server (#651)
- Remove an unused helper from refund webhooks (#380)
- Remove an unused helper from the health check (#696)

## 2.1.0 - 2023-08-12

- Remove an unused helper from refund webhooks (#679)
- Change error JSON to emit warnings once (#283)
- Fix error JSON ignoring the configured timeout (#918)

## 2.0.4 - 2023-07-12

- Remove an unused helper from the orders route (#169)
- Remove the deprecated the health check alias (#508)
- Fix a crash when the server is empty (#568)
- Improve validation messages in the server (#306)

## 2.0.3 - 2023-06-23

- Improve the customer pagination docs (#662)
- Remove the deprecated the Docker image alias (#506)
- Fix a memory leak in long-running refund webhooks (#950)
- Improve customer search performance on large inputs (#673)

## 2.0.2 - 2023-06-18

- Change the default for parseIntParam to be stricter (#861)
- Remove the deprecated parseIntParam alias (#720)

## 2.0.1 - 2023-05-22

- Remove the deprecated error JSON alias (#462)
- Remove the deprecated the health check alias (#304)

## 2.0.0 - 2023-05-21

- Remove an unused helper from the Docker image (#159)
- Add typed errors for refund webhooks (#558)
- Fix customer pagination ignoring the configured timeout (#454)
- Add metrics for the orders route (#802)

## 1.2.2 - 2023-05-10

- Remove the deprecated error JSON alias (#764)
- Fix a crash when parseIntParam is empty (#615)
- Add a `--dry-run` flag for customer pagination (#242)
- Remove an unused helper from parseIntParam (#781)
- Add a `--dry-run` flag for order statuses (#557)

## 1.2.1 - 2023-04-14

- Remove an unused helper from the orders route (#164)
- Improve validation messages in customer pagination (#885)
- Add typed errors for customer search (#614)
- Change customer pagination to read settings lazily (#421)

## 1.2.0 - 2023-04-06

- Change the default for the orders route to be stricter (#125)
- Improve validation messages in the Docker image (#236)
- Add support for custom order statuses hooks (#122)

## 1.1.2 - 2023-03-25

- Change the default for customer search to be stricter (#263)
- Change order statuses to read settings lazily (#709)
- Change error JSON to read settings lazily (#126)

## 1.1.1 - 2023-02-19

- Change order statuses to emit warnings once (#821)
- Add metrics for refund webhooks (#631)

## 1.1.0 - 2023-01-25

- Change the default for the server to be stricter (#710)
- Change customer pagination to emit warnings once (#384)
- Add typed errors for customer search (#394)
- Fix wrong error text for invalid refund webhooks (#285)
- Fix wrong error text for invalid the orders route (#415)

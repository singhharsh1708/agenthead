# Changelog

All notable changes to fetchkit are listed here.

## 5.3.1 - 2024-08-26

- Fix a crash when the ETag cache is empty (#285)
- Improve the ETag cache performance on large inputs (#627)
- Change the fetch transport to emit warnings once (#595)

## 5.3.0 - 2024-07-27

- Add a `--dry-run` flag for withQuery (#752)
- Improve logging around request bodies (#524)
- Fix wrong error text for invalid joinUrl (#297)

## 5.2.1 - 2024-07-16

- Remove an unused helper from HttpError (#908)
- Add typed errors for token refresh (#496)
- Fix a crash when HttpError is empty (#853)

## 5.2.0 - 2024-06-01

- Change withQuery to emit warnings once (#244)
- Add metrics for the ETag cache (#999)
- Remove the deprecated withQuery alias (#415)
- Change the retry policy to read settings lazily (#925)

## 5.1.0 - 2024-06-17

- Add a `--dry-run` flag for NetworkError (#944)
- Change the default for request bodies to be stricter (#755)

## 5.0.4 - 2024-06-12

- Fix a race in NetworkError on shutdown (#440)
- Improve validation messages in the retry policy (#850)
- Remove an unused helper from withQuery (#713)

## 5.0.3 - 2024-05-05

- Improve the HttpError docs (#479)
- Remove an unused helper from withQuery (#970)
- Fix a race in HttpError on shutdown (#705)
- Fix a crash when token refresh is empty (#230)
- Fix a crash when joinUrl is empty (#988)

## 5.0.2 - 2024-05-02

- Fix an off-by-one in mergeHeaders (#219)
- Fix the retry policy ignoring the configured timeout (#332)
- Improve logging around HttpError (#716)
- Fix NetworkError ignoring the configured timeout (#809)
- Improve logging around mergeHeaders (#319)

## 5.0.1 - 2024-04-05

- Improve the joinUrl docs (#635)
- Remove an unused helper from the retry policy (#791)
- Add metrics for the retry policy (#512)
- Improve joinUrl performance on large inputs (#444)
- Improve request bodies performance on large inputs (#597)

## 5.0.0 - 2024-04-19

- Fix a race in the ETag cache on shutdown (#809)
- Add metrics for token refresh (#501)

## 4.2.1 - 2024-04-10

- Change Cache-Control parsing to read settings lazily (#513)
- Remove an unused helper from NetworkError (#485)

## 4.2.0 - 2024-04-12

- Fix a crash when Cache-Control parsing is empty (#266)
- Improve logging around the fetch transport (#575)

## 4.1.0 - 2024-04-17

- Improve logging around token refresh (#251)
- Improve validation messages in NetworkError (#570)
- Add support for custom joinUrl hooks (#663)
- Add a `--dry-run` flag for the fetch transport (#677)
- Remove the deprecated token refresh alias (#853)

## 4.0.2 - 2024-03-17

- Fix a memory leak in long-running mergeHeaders (#714)
- Fix a memory leak in long-running the retry policy (#927)
- Add support for custom token refresh hooks (#540)

## 4.0.1 - 2024-02-02

- Add a `--dry-run` flag for mergeHeaders (#246)
- Add support for custom joinUrl hooks (#785)
- Fix wrong error text for invalid the retry policy (#870)

## 4.0.0 - 2024-01-26

- Fix the retry policy ignoring the configured timeout (#531)
- Fix a crash when NetworkError is empty (#242)
- Add metrics for the ETag cache (#761)
- Remove an unused helper from request bodies (#108)
- Change the default for token refresh to be stricter (#433)

## 3.1.1 - 2024-01-07

- Add typed errors for joinUrl (#600)
- Fix an off-by-one in NetworkError (#366)

## 3.1.0 - 2024-01-04

- Improve token refresh performance on large inputs (#949)
- Fix a memory leak in long-running the ETag cache (#588)
- Fix a race in request bodies on shutdown (#378)
- Remove an unused helper from the retry policy (#750)

## 3.0.3 - 2024-01-11

- Add support for custom NetworkError hooks (#906)
- Remove the deprecated joinUrl alias (#805)

## 3.0.2 - 2024-01-26

- Fix a crash when the retry policy is empty (#868)
- Remove the deprecated the retry policy alias (#644)
- Add metrics for the fetch transport (#375)
- Improve validation messages in HttpError (#659)

## 3.0.1 - 2024-01-09

- Add a `--dry-run` flag for the retry policy (#869)
- Remove an unused helper from request bodies (#655)
- Fix wrong error text for invalid token refresh (#584)

## 3.0.0 - 2024-01-20

- Remove an unused helper from joinUrl (#294)
- Change the default for token refresh to be stricter (#960)
- Fix a memory leak in long-running HttpError (#491)
- Improve the ETag cache performance on large inputs (#531)
- Change the fetch transport to emit warnings once (#787)

## 2.0.3 - 2023-12-27

- Remove an unused helper from HttpError (#351)
- Improve the the ETag cache docs (#556)
- Add metrics for HttpError (#689)

## 2.0.2 - 2023-11-05

- Change mergeHeaders to read settings lazily (#603)
- Change the fetch transport to emit warnings once (#315)
- Remove the deprecated joinUrl alias (#423)
- Change HttpError to read settings lazily (#141)

## 2.0.1 - 2023-11-25

- Remove an unused helper from the retry policy (#779)
- Improve logging around request bodies (#862)
- Remove an unused helper from mergeHeaders (#775)

## 2.0.0 - 2023-11-02

- Improve logging around the ETag cache (#458)
- Fix an off-by-one in joinUrl (#311)

## 1.6.2 - 2023-11-22

- Improve logging around token refresh (#141)
- Fix a crash when joinUrl is empty (#239)
- Remove the deprecated NetworkError alias (#849)
- Improve the Cache-Control parsing docs (#683)

## 1.6.1 - 2023-11-09

- Fix a race in the ETag cache on shutdown (#901)
- Fix withQuery ignoring the configured timeout (#749)
- Change the default for the ETag cache to be stricter (#926)
- Fix an off-by-one in mergeHeaders (#470)
- Remove the deprecated joinUrl alias (#284)

## 1.6.0 - 2023-11-09

- Change the default for withQuery to be stricter (#972)
- Add metrics for request bodies (#213)

## 1.5.0 - 2023-10-16

- Fix wrong error text for invalid NetworkError (#719)
- Change mergeHeaders to emit warnings once (#427)
- Change the default for the fetch transport to be stricter (#380)
- Improve validation messages in joinUrl (#143)
- Change the default for NetworkError to be stricter (#874)

## 1.4.3 - 2023-09-01

- Change HttpError to read settings lazily (#530)
- Improve logging around Cache-Control parsing (#638)
- Remove an unused helper from mergeHeaders (#188)

## 1.4.2 - 2023-08-24

- Add a `--dry-run` flag for joinUrl (#445)
- Remove the deprecated request bodies alias (#340)
- Remove an unused helper from Cache-Control parsing (#835)
- Improve the the ETag cache docs (#486)
- Fix a memory leak in long-running joinUrl (#988)

## 1.4.1 - 2023-07-21

- Remove an unused helper from mergeHeaders (#519)
- Improve request bodies performance on large inputs (#946)
- Improve token refresh performance on large inputs (#746)

## 1.4.0 - 2023-07-06

- Change the fetch transport to emit warnings once (#524)
- Add a JSON reporter for the retry policy (#171)

## 1.3.0 - 2023-06-03

- Change request bodies to read settings lazily (#873)
- Change mergeHeaders to read settings lazily (#193)
- Fix request bodies ignoring the configured timeout (#765)
- Add support for custom request bodies hooks (#932)

## 1.2.4 - 2023-05-22

- Add support for custom the ETag cache hooks (#555)
- Fix a crash when the fetch transport is empty (#907)

## 1.2.3 - 2023-04-19

- Change the default for joinUrl to be stricter (#134)
- Fix wrong error text for invalid NetworkError (#502)

## 1.2.2 - 2023-03-27

- Fix a race in the fetch transport on shutdown (#655)
- Improve logging around Cache-Control parsing (#364)
- Add support for custom token refresh hooks (#902)
- Fix an off-by-one in Cache-Control parsing (#436)

## 1.2.1 - 2023-02-22

- Add support for custom joinUrl hooks (#431)
- Remove the deprecated withQuery alias (#184)
- Fix a crash when HttpError is empty (#681)

## 1.2.0 - 2023-01-02

- Add typed errors for the retry policy (#852)
- Improve the the retry policy docs (#685)
- Improve the NetworkError docs (#686)
- Fix an off-by-one in Cache-Control parsing (#835)

## 1.1.0 - 2023-01-01

- Remove the deprecated Cache-Control parsing alias (#208)
- Fix wrong error text for invalid Cache-Control parsing (#120)
- Remove an unused helper from NetworkError (#467)

## 1.0.1 - 2023-01-10

- Fix a race in the retry policy on shutdown (#533)
- Change the default for request bodies to be stricter (#233)

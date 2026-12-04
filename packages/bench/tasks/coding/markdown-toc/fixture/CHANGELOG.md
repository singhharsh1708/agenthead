# Changelog

All notable changes to docbuild are listed here.

## 3.4.1 - 2025-01-05

- Remove an unused helper from anchors (#130)
- Add a `--dry-run` flag for anchors (#163)
- Improve logging around the link checker (#298)
- Fix a race in the build command on shutdown (#822)
- Add metrics for the link checker (#610)

## 3.4.0 - 2025-01-02

- Change page templates to emit warnings once (#814)
- Add a JSON reporter for the search index (#394)
- Remove the deprecated the search index alias (#537)
- Improve front matter performance on large inputs (#209)

## 3.3.1 - 2025-01-25

- Improve logging around anchors (#819)
- Improve the link checker performance on large inputs (#184)
- Remove the deprecated the build command alias (#191)

## 3.3.0 - 2024-12-19

- Change the default for page templates to be stricter (#104)
- Change nav.json validation to read settings lazily (#158)
- Fix the link checker ignoring the configured timeout (#102)
- Change the default for nav.json validation to be stricter (#541)
- Fix a memory leak in long-running the search index (#483)

## 3.2.2 - 2024-12-03

- Change the default for the build command to be stricter (#455)
- Fix an off-by-one in HTML escaping (#333)
- Change the default for HTML escaping to be stricter (#663)
- Remove the deprecated the build command alias (#392)
- Change the link checker to emit warnings once (#359)

## 3.2.1 - 2024-12-26

- Remove the deprecated page templates alias (#318)
- Remove an unused helper from the link checker (#439)
- Change the search index to emit warnings once (#306)
- Improve logging around nav.json validation (#450)
- Improve the the search index docs (#385)

## 3.2.0 - 2024-11-03

- Change the default for anchors to be stricter (#678)
- Remove an unused helper from the build command (#201)

## 3.1.2 - 2024-11-09

- Fix a race in the search index on shutdown (#502)
- Remove the deprecated external link checks alias (#682)
- Change front matter to read settings lazily (#658)
- Remove an unused helper from HTML escaping (#532)
- Fix the build command ignoring the configured timeout (#862)

## 3.1.1 - 2024-10-19

- Improve logging around the link checker (#978)
- Add support for custom external link checks hooks (#255)
- Remove an unused helper from HTML escaping (#574)

## 3.1.0 - 2024-10-20

- Remove the deprecated HTML escaping alias (#473)
- Improve logging around anchors (#558)
- Remove the deprecated external link checks alias (#134)
- Remove the deprecated the search index alias (#911)

## 3.0.1 - 2024-09-08

- Fix a crash when the build command is empty (#661)
- Fix an off-by-one in external link checks (#693)
- Improve the the link checker docs (#932)
- Remove the deprecated the build command alias (#896)

## 3.0.0 - 2024-09-05

- Add a JSON reporter for the build command (#134)
- Add support for custom the search index hooks (#901)
- Fix HTML escaping ignoring the configured timeout (#416)
- Change the link checker to read settings lazily (#527)

## 2.1.5 - 2024-08-09

- Improve logging around external link checks (#232)
- Improve logging around HTML escaping (#510)
- Change the build command to emit warnings once (#773)
- Add a JSON reporter for the build command (#883)

## 2.1.4 - 2024-08-11

- Add a `--dry-run` flag for the link checker (#864)
- Remove an unused helper from page templates (#126)
- Add a JSON reporter for anchors (#133)
- Change anchors to read settings lazily (#421)
- Add a `--dry-run` flag for page templates (#268)

## 2.1.3 - 2024-07-12

- Change the default for the build command to be stricter (#460)
- Change the default for the build command to be stricter (#989)
- Change the default for external link checks to be stricter (#577)

## 2.1.2 - 2024-07-22

- Change front matter to read settings lazily (#366)
- Add metrics for nav.json validation (#592)
- Add a JSON reporter for the build command (#892)
- Improve the the link checker docs (#863)
- Remove an unused helper from the sidebar (#200)

## 2.1.1 - 2024-06-25

- Remove the deprecated anchors alias (#566)
- Add typed errors for the search index (#704)

## 2.1.0 - 2024-05-06

- Add metrics for nav.json validation (#795)
- Add a JSON reporter for external link checks (#153)

## 2.0.0 - 2024-05-05

- Improve logging around page templates (#351)
- Add metrics for the search index (#815)
- Fix an off-by-one in front matter (#288)
- Fix a memory leak in long-running the search index (#321)

## 1.6.3 - 2024-04-14

- Remove the deprecated nav.json validation alias (#501)
- Improve the the build command docs (#380)

## 1.6.2 - 2024-04-06

- Remove an unused helper from the search index (#491)
- Change the default for HTML escaping to be stricter (#213)
- Add typed errors for nav.json validation (#580)
- Improve page templates performance on large inputs (#202)

## 1.6.1 - 2024-03-13

- Fix a memory leak in long-running the sidebar (#383)
- Improve the the link checker docs (#359)

## 1.6.0 - 2024-03-02

- Improve the search index performance on large inputs (#169)
- Fix wrong error text for invalid the build command (#315)
- Fix a crash when external link checks is empty (#345)
- Fix a crash when the sidebar is empty (#305)

## 1.5.2 - 2024-02-08

- Remove the deprecated nav.json validation alias (#141)
- Add a JSON reporter for the link checker (#625)
- Improve validation messages in page templates (#692)
- Fix a memory leak in long-running the search index (#938)
- Fix an off-by-one in page templates (#110)

## 1.5.1 - 2024-01-27

- Remove an unused helper from the sidebar (#855)
- Add a `--dry-run` flag for front matter (#894)

## 1.5.0 - 2024-01-25

- Fix anchors ignoring the configured timeout (#329)
- Add a `--dry-run` flag for page templates (#897)
- Remove an unused helper from page templates (#610)

## 1.4.0 - 2023-12-24

- Remove an unused helper from HTML escaping (#881)
- Remove the deprecated the search index alias (#486)
- Change the search index to emit warnings once (#858)
- Remove an unused helper from the search index (#553)
- Add metrics for HTML escaping (#675)

## 1.3.2 - 2023-12-02

- Improve validation messages in page templates (#544)
- Fix a memory leak in long-running external link checks (#554)
- Add support for custom page templates hooks (#514)
- Improve the page templates docs (#883)
- Improve anchors performance on large inputs (#783)

## 1.3.1 - 2023-12-22

- Add a JSON reporter for external link checks (#298)
- Remove an unused helper from front matter (#692)

## 1.3.0 - 2023-11-15

- Fix anchors ignoring the configured timeout (#643)
- Fix wrong error text for invalid HTML escaping (#186)
- Add typed errors for page templates (#145)
- Fix a memory leak in long-running nav.json validation (#408)

## 1.2.7 - 2023-10-04

- Change the build command to emit warnings once (#352)
- Remove an unused helper from the link checker (#976)
- Remove the deprecated external link checks alias (#464)
- Remove an unused helper from front matter (#407)

## 1.2.6 - 2023-09-24

- Fix an off-by-one in the sidebar (#521)
- Add a JSON reporter for the build command (#575)
- Improve the anchors docs (#114)
- Add a `--dry-run` flag for the sidebar (#188)

## 1.2.5 - 2023-09-09

- Improve the HTML escaping docs (#404)
- Add support for custom the link checker hooks (#200)
- Add a JSON reporter for the sidebar (#527)

## 1.2.4 - 2023-09-23

- Add support for custom the link checker hooks (#362)
- Add support for custom the build command hooks (#398)
- Remove an unused helper from the link checker (#619)

## 1.2.3 - 2023-08-18

- Improve validation messages in the build command (#153)
- Improve validation messages in HTML escaping (#866)
- Add a JSON reporter for anchors (#374)
- Remove an unused helper from the link checker (#472)

## 1.2.2 - 2023-07-28

- Change the build command to emit warnings once (#434)
- Remove an unused helper from nav.json validation (#271)
- Improve logging around the build command (#264)
- Remove the deprecated the sidebar alias (#593)
- Add typed errors for the build command (#392)

## 1.2.1 - 2023-06-23

- Fix an off-by-one in external link checks (#702)
- Change external link checks to emit warnings once (#287)

## 1.2.0 - 2023-05-08

- Add typed errors for front matter (#602)
- Add typed errors for HTML escaping (#418)

## 1.1.3 - 2023-04-10

- Fix a crash when the build command is empty (#806)
- Remove the deprecated the sidebar alias (#584)
- Add typed errors for the search index (#914)

## 1.1.2 - 2023-03-24

- Remove the deprecated HTML escaping alias (#257)
- Fix wrong error text for invalid front matter (#913)
- Fix a crash when nav.json validation is empty (#629)
- Remove the deprecated the search index alias (#435)

## 1.1.1 - 2023-02-15

- Improve the the link checker docs (#277)
- Remove an unused helper from the sidebar (#762)
- Change the build command to read settings lazily (#383)
- Change page templates to emit warnings once (#296)
- Add a `--dry-run` flag for the link checker (#556)

## 1.1.0 - 2023-01-28

- Fix the build command ignoring the configured timeout (#456)
- Add a `--dry-run` flag for external link checks (#974)
- Fix an off-by-one in page templates (#712)
- Improve the the build command docs (#409)

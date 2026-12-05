// Cumulative hashes of shipped guidance, including the current version.
// Historical skills include predecessor paths and merges; existing hashes are never dropped.
// Regenerate from a full checkout: node scripts/generate-setup-guidance-hashes.mjs
export const currentSkillHash =
  "8e85d0347d4c387f084d44d5666821306cf1faca7ec41aa3f93cdf2d7fd9f716";

export const previousGuidanceHashes = {
  skill: [
    "0a24ecd49da850cd74dfbb2ffec5a492379a465ac73866026949f2081d796dde",
    "475604071b236fee43c6712a949695fc4bb1e4550abf457597ab81dbed47b00f",
    "8e85d0347d4c387f084d44d5666821306cf1faca7ec41aa3f93cdf2d7fd9f716",
    "b6856d9cdbff303fcad59de9c2031dc0b045cb892be76853563debf6a5c7c16c",
    "f87fb80d2c9b2767e46d692f97d8b788d8a1301ef1cacc6e41f575998fe2b1d4",
  ],
  agentsSnippet: [
    "415f8d475dc1d54c85e78a4ab77c4d4644a9036e051b4890e7e7c04c7769e7d1",
    "4519462406174411eefb9fb50a9942400ec531d73c9736957413143364c81400",
    "5db5e34bb0fee5bb56638f80e04c412e2efef1932e6aa8bd78441905168c50e2",
    "8bbbdd4c877669b2cd29de0ff9129c75f57bea8d099bd431374fa6fd768499de",
    "d7588a13f97bc041e30c8d8ac1bfc969d394675b396e866fafd0813760df0b49",
  ],
  cursorRule: [
    "532f6378cc18eba2e3bd4b549102b8cf055a7a723102420571e64b9a73abe592",
    "65e02550b2f93f77f4a0c3a0c723db77fabf7e99b1b650638d4e461e168ff286",
    "80011032475bf2fa514231a37e63a645b42ab23d22c5b6a591ccf0a1c5988d46",
    "818029f539af8e97e2dac1b8287324819787ccf19fb59d318ba8f4c6aae8bfe9",
    "bad06cc69219c2dee085e5e0d632252bca5532c5234427cee2f39720481baacb",
  ],
};

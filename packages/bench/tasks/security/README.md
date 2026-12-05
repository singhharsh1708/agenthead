# Defensive security benchmark fixtures

These two tiny projects are intentionally vulnerable synthetic TEST FIXTURES under
AgentHead's Apache-2.0 license. Never deploy or use them with real credentials or
data. The credential is fake. No sample is executed by scanner parsing tests.
Recorded scanner outputs live in `packages/security/fixtures/`; security tests
assert their normalized findings without installing scanner binaries.

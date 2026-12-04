# API keys

Keys look like `gk_live_` followed by 32 hex characters (`gk_test_` in
staging). Only a SHA-256 hash of each key is stored. A key belongs to one
client and has a list of route groups it may call.

Revoked keys are rejected with 401 within one sync interval (30 s).

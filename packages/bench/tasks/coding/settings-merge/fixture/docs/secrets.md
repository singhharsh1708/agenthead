# Secrets

Secrets are never stored in `config/`. A setting whose value is
`"secret:<name>"` is resolved at load time from the secret store configured
with `SETTLER_SECRETS_DIR` (one file per secret). `settler show` prints
resolved settings with secret values masked.

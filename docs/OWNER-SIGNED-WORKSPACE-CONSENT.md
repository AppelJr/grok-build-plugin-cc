# Owner-signed workspace consent

The bridge fails closed before starting a Grok provider process unless the current
workspace has an owner-signed consent record.

Default record path: `.grok-build/owner-consent.json`. Override with
`--consent-file <path>` on `run`, `review`, or `critique`.

The bridge verifies an Ed25519 signature over canonical JSON (UTF-8, recursively
sorted object keys, compact separators), excluding only the `signature` property.
The trusted public key must be supplied out-of-band in
`GROK_OWNER_CONSENT_PUBLIC_KEY` as PEM. A trusted owner-managed launcher must
also set `SOVEREIGN_EXECUTION_ENVIRONMENT=local-process` and
`SOVEREIGN_SANDBOX=none` only after checking the actual execution host.
Unset or mismatched markers are denied. Never put the private key in the
repository, consent file, prompt, or environment used by the provider.

Required signed fields:

- `version`: `sovereignty-workspace-consent/1`
- `owner`: non-empty owner identifier
- `workspace_root`: exact real path
- `repository`: exact `git remote get-url origin` value
- `branch`: exact current branch
- `provider`: `grok`
- `executor`: `grok-cli`
- `execution_environment`: `local-process`
- `sandbox`: `none`
- `operations`: includes `read`; must also include `write` for `run --write`
- `issued_at`, `expires_at`: ISO-8601 timestamps
- `nonce`: at least 16 characters
- `signature`: base64 Ed25519 signature

The bridge rejects missing, invalid, expired, context-mismatched, or
insufficient consent. It also rejects known hosted execution markers
(`VERCEL`, `GITHUB_ACTIONS`, `CODESPACES`) and a non-none `GROK_SANDBOX`.
The consent is checked again by the background worker immediately before provider
execution. The environment markers are assertions made by the trusted launcher; the bridge
cannot independently prove host integrity or inspect every provider-side
infrastructure hop. This contract blocks execution when the launcher has not
made the explicit local/no-sandbox declaration; it is not cryptographic proof
of the provider's internal network topology. The nonce is a unique consent
identifier, not a replay database.

## Behavior

- `check` remains a local CLI/authentication diagnostic and does not upload workspace content.
- `review` and `critique` require signed read consent.
- `run` requires signed read consent by default.
- `run --write` requires signed read+write consent.
- The delegate agent no longer adds `--write` automatically.
- Consent denial occurs before `runHeadlessAgent` starts.

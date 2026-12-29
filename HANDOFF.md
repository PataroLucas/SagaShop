# SagaShop · S3-REV-FIX

Phase 4 · S3 · `IN_PROGRESS` · 2026-12-29 (America/Sao_Paulo)
OpenAI Codex · `gpt-6.3-astra` · requested effort `xhigh` · branch `fix/s3-rev-high` from `181b723`.

**3A** · Added the opt-in `shopping` profile for `shop-s2-s3` and its disposable test projects. The launcher selects S3 services and checksum migrations together. Ordering runs only `dist/api.js`. Both owners use their own DB credentials, dual-purpose mTLS certificates and loopback readiness checks.

The isolated provisioning check initially rejected the new lab name. It now verifies four S2 services versus six joint services, one published loopback port, exact certificate SAN and both EKUs, password pairing and the probe definitions. Shell syntax and `pnpm check` passed with 186 tests, lint, strict types and nine builds. Live migrations are pending.

**Next action** · 3B · Exercise real registration through quote, inspect applied checksums and run regressions S2–S5.

## Resume on another PC

Use a clean clone with Node 26.15.1, pnpm 11.29.1, Docker Compose and OpenSSL.

```bash
git fetch origin
git switch fix/s3-rev-high
git merge --ff-only origin/fix/s3-rev-high
git log -1 --stat
pnpm install --frozen-lockfile
```

See [checkpoint history and scope](docs/handoffs/S3-REV-FIX.md) and [independent findings](docs/reviews/s3.md#s3-rev-independent-review).
Preserve unrelated edits, existing labs and volumes. Keep secrets local. Only push to `origin/fix/s3-rev-high`.
Public checkout and notifications stay closed. No S8 work. Independent `S3-RECHECK` is required before merge.

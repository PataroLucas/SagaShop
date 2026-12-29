# SagaShop · S3-REV-FIX

Phase 4 · S3 · `IN_PROGRESS` · 2026-12-29 (America/Sao_Paulo)
OpenAI Codex · `gpt-6.3-astra` · requested effort `xhigh` · branch `fix/s3-rev-high` from `181b723`.

**1B tests** · Added five mTLS regression cases covering withheld bodies, caller restrictions, saturation and recovery, header hygiene and malformed paths. Both services now have executable loopback checks.

`pnpm check` passed with 180 tests, lint, strict types and nine builds. `bash -n tests/s3/lab.sh` passed. The full S3 suite is pending.

**Next action** · Run `bash tests/s3/check.sh` on this checkpoint.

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

# SagaShop · S3-REV-FIX

Phase 4 · S3 · `IN_PROGRESS` · 2026-12-29 (America/Sao_Paulo)
OpenAI Codex · `gpt-6.3-astra` · requested effort `xhigh` · branch `fix/s3-rev-high` from `181b723`.

**2A** · Validated and forwarded keyed requests and single contract-approved Location headers. Shared the cart error classifier and W3C parser across both adapters. The edge resets incoming traces. The joint Compose lab must set `SHOP_TRUST_PROXY_TRACE=1` for authenticated proxy hops. Private fixtures retain their existing trace boundary.

The isolated HTTPS probe went from five 400s to 201, 400, 400, 422 and 422 for valid, duplicate, malformed keys and quantities 0 and 100. All eight targeted tests and `pnpm check` passed (186 tests in 17 files, lint, strict types and nine builds).

**Next action** · 2B · Add the six B3–B5 proxy routes and verify that all five checkout and notification routes still give 404.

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

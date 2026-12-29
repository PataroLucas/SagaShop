# SagaShop · S3-REV-FIX

Phase 4 · S3 · `IN_PROGRESS` · 2026-12-29 (America/Sao_Paulo)
OpenAI Codex · `gpt-6.3-astra` · requested effort `xhigh` · branch `fix/s3-rev-high` from `181b723`.

**2B routes** · Exposed six B3–B5 operations, added bounded Inventory and Ordering upstreams and closed their agents on shutdown. The Ordering entry point remains unchanged.

`pnpm check` passed (186 tests, lint, strict types and nine builds). An isolated HTTPS check against the built proxy changed the six protected paths from 404 to 401 without a bearer. All five order and notification paths still returned 404.

**Next action** · Run `pnpm test:s2` in a disposable clean copy to keep the original labs intact.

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

# Handoff — SagaShop (`fix/s3-rev-high`)

> Checkpoint ativo para continuidade em outro PC. Atualizado automaticamente a cada etapa (e em caso de esgotamento de cota do OpenAI Codex) e enviado via `git push` para `origin/fix/s3-rev-high`.

## 1. Estado atual
- **Branch ativa no remoto:** `fix/s3-rev-high` (baseada em `main` @ `181b723`).
- **Objetivo atual:** corrigir os 2 achados **High** obrigatórios que bloqueiam merge ([docs/reviews/s3.md](docs/reviews/s3.md#s3-rev-independent-review)):
  - `S3-REV-1`: admissão pré-corpo em `@shop/service-io` (mTLS peer SAN, limite `active >= 32`, higiene de headers, `frameworkErrors` RFC 9457, isolamento de probes `/live`/`/ready`/`/workers/ready`).
  - `S3-REV-2`: compatibilidade S2↔S3 (`Idempotency-Key` e `Location` em `@shop/runtime`, `422 invalid_quantity`, propagação de trace `traceparent`, rotas B3/B4/B5 em `apps/proxy`, provisioning/probes/migrations + teste E2E real S2↔S3).
- **Fronteira preservada:** checkout público (`/v1/orders*`, `/v1/notifications`) permanece **FECHADO**; sem S8.
- **Rota de implementação:** OpenAI Codex `gpt-6.3-astra` (`xhigh`), supervisionado por Antigravity Gemini Neon para checkpoint + push a cada etapa.
- **Progresso atual:** Etapa 0 concluída (branch + handoff criados); iniciando **Stage 1 (`S3-REV-1`)**.

## 2. Etapas e status
1. **Stage 1 (`S3-REV-1`):** `PENDING` — `@shop/service-io` pré-corpo, `frameworkErrors`, probes e regressões.
2. **Stage 2 (`S3-REV-2a`):** `PENDING` — `@shop/runtime`, `apps/proxy` (B3/B4/B5 apenas), `422 invalid_quantity` e trace unificado.
3. **Stage 3 (`S3-REV-2b`):** `PENDING` — Compose/certs/probes/checksum-migrations e teste de integração live S2↔S3.

Detalhes completos por etapa, evidências e lista de arquivos em [docs/handoffs/S3-REV-FIX.md](docs/handoffs/S3-REV-FIX.md).

## 3. Como retomar em outro computador
```bash
git fetch origin
git checkout -B fix/s3-rev-high origin/fix/s3-rev-high
git log -n 5 --stat
```
Depois, leia [HANDOFF.md](HANDOFF.md) e [docs/handoffs/S3-REV-FIX.md](docs/handoffs/S3-REV-FIX.md), rode `pnpm install --frozen-lockfile` (Node `26.15.1`, pnpm `11.29.1`, Docker Compose, OpenSSL) e continue no **OpenAI Codex `gpt-6.3-astra` (`xhigh`)** a partir da primeira etapa marcada como `PARTIAL` ou `PENDING`.

## 4. Pendências de ambiente (sem segredos)
- Nenhum segredo ou certificado é versionado (`.local/` fica ignorado no Git e é gerado localmente por `prepare.mjs` ou `tests/s3/lab.sh`).
- Após concluir as 3 etapas, rodar revalidação independente (`S3-RECHECK` em modelo de família diferente do Codex) antes de fazer merge em `main`.

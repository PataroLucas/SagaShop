# Handoff — `ecommerce-backend`

> Historical transfer snapshot. The owner subsequently authorized S2. See the [current checkpoint](docs/handoffs/S2.md) and [project state](PROJECT_STATE.md) for local progress and review limits.

## 1. Estado atual
- **Governança:** Gate 1 (arquitetura) e Gate 2 (apenas **Phase 3 / Sprint S1: `F1–F4`**) aprovados em 2026-12-27. Sprints `S2+` seguem bloqueadas.
- **Documentação:** Fases 0, 1 e 2 concluídas em `README.md`, `PROJECT_STATE.md`, `TASKS.md`, `ROADMAP.md`, `MODEL_ROUTING.md` e `docs/**`.
- **F1 (Toolchain/Workspace):** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json` e `eslint.config.js` (regra `workspace/scope`) implementados. `pnpm check` (`lint`, `typecheck`, `test`, `build`) passou com **25/25 testes** (`packages/contracts/test/messages.test.ts`: 17; `apps/ordering/test/health.test.ts`: 4; `tests/unit/boundaries.test.ts`: 4).
- **F3 (Contratos — parcial):** `packages/contracts/src/schema.ts` e `packages/contracts/src/messages.ts` implementados (14 tipos de mensagem, `StockUndone` com `priorState` opcional, `lineDigest`, limite 32 KiB).
- **F4 (Ordering — parcial):** `apps/ordering/src/health.ts` (`/live`, `/ready`, `/workers/ready`, `drain()`, logs sem segredos) e `apps/ordering/src/admission.ts` (`Admission`/`Gate`, reserva para `probe`, alternância `lookup`/`cancel`) implementados e cobertos por testes unitários.
- **F2 (Infraestrutura — parcial):** `compose.yaml` e `infrastructure/compose/*` criados. Última correção ajustou `infrastructure/compose/start-broker.sh` para corrigir permissão/dono de `/var/lib/rabbitmq/.erlang.cookie` (`eacces`) e recriou o container `broker`.

## 2. Em andamento / pendente
- **Ponto de parada:** F2 estava no início da validação em runtime do Compose/Podman; F3 (HTTP) e F4 (`main.ts` + runtime) ainda incompletos.
- **Próximos passos imediatos (somente S1 / `F1–F4`):**
  1. **F3:** criar `packages/contracts/src/index.ts` (referenciado por `packages/contracts/package.json`) e contratos/fixtures HTTP (`docs/contracts/http.md`).
  2. **F4:** criar `apps/ordering/src/main.ts` ligando `health.ts`/`admission.ts` ao PostgreSQL (TLS + checagem `foundation.migrations`), RabbitMQ (AMQPS + recuperação sem derrubar `/ready`) e shutdown gracioso.
  3. **F2 + integração:** criar `tests/integration/run.mjs` (profile `checks` no `compose.yaml`) e validar em runtime `db`, `broker`, `ordering` e `checks` (TLS, isolamento de bancos/ACLs, bindings, mandatory return/confirm, overflow, persistência e restart).
  4. Atualizar `docs/handoffs/S1.md` e `PROJECT_STATE.md`, e obter revisão independente de S1 antes de pedir autorização para S2.

## 3. Arquivos relevantes
- **Estado e regras:** `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `PROJECT_STATE.md`, `TASKS.md`, `ROADMAP.md`, `MODEL_ROUTING.md`, `docs/handoffs/S1.md`.
- **F1:** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.node-version`, `tsconfig.base.json`, `eslint.config.js`, `tests/unit/boundaries.test.ts`.
- **F3:** `packages/contracts/package.json`, `packages/contracts/src/schema.ts`, `packages/contracts/src/messages.ts`, `packages/contracts/test/messages.test.ts`.
- **F4:** `apps/ordering/package.json`, `apps/ordering/src/health.ts`, `apps/ordering/src/admission.ts`, `apps/ordering/test/health.test.ts`.
- **F2:** `compose.yaml`, `infrastructure/compose/prepare.mjs`, `infrastructure/compose/init.sh`, `infrastructure/compose/pg_hba.conf`, `infrastructure/compose/rabbitmq.conf`, `infrastructure/compose/start-db.sh`, `infrastructure/compose/start-broker.sh`, `infrastructure/compose/lab.sh`.

## 4. Decisões técnicas
- **Modelo fixado para S1:** `AGENTS.md` e `MODEL_ROUTING.md` fixam S1 (`F1–F4`) em `OpenAI Codex gpt-6.3-astra` (`xhigh`), sem fallback para outro modelo/provedor por limite de uso.
- **Arquitetura (ADRs 001–010):** 5 serviços (Identity, Catalog, Ordering, Inventory, Payment) com PostgreSQL privado por serviço, RabbitMQ (Saga orquestrada + Outbox) e Fastify; sem Redis, Kafka ou gRPC inicialmente.
- **Isolamento de runtime:** `.node-version` fixa Node `26.15.1` e `package.json` fixa `pnpm@11.29.1` (`engineStrict: true`). No PC anterior foram isolados em `.tools/` (ignorado no Git) porque o host tinha Node 18 e socket Docker bloqueado (`lab.sh` suporta `ENGINE=podman`).
- **Segurança local:** Postgres exige `hostssl` + `scram-sha-256`; RabbitMQ usa apenas AMQPS (`5671`, `listeners.tcp = none`) com usuários/permissões/topologia gerados por `prepare.mjs` em `definitions.json` dentro de `.local/` (ignorado no Git).
- **Compatibilidade de mensagens:** `StockUndone` aceita omissão legada de `priorState` e valida pares `(priorState, effect)` quando presente; `ReserveStock` valida ordenação de `lines` por `sku` + SHA-256 em `lineDigest`.

## 5. Pendências de ambiente (outro PC)
- Não há `.env` nem segredos versionados; certificados e senhas locais ficam em `.local/<lab>/` (gerados localmente).
- Pré-requisitos no novo PC: **Node `26.15.1`**, **`pnpm@11.29.1`**, **`openssl`**, e **Docker** (ou **Podman** rootless com `ENGINE=podman` + `docker compose` CLI compatível).
- Comandos ao abrir o repo no novo PC:
  1. `pnpm install --frozen-lockfile`
  2. `pnpm check`
  3. `node infrastructure/compose/prepare.mjs` (exige `packages/contracts/dist/messages.js` compilado pelo passo anterior e `openssl`)
  4. `sh infrastructure/compose/lab.sh up -d` (ou `ENGINE=podman sh infrastructure/compose/lab.sh up -d`)

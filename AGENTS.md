# Engineering instructions

Read [project state](PROJECT_STATE.md), [tasks](TASKS.md), [model routing](MODEL_ROUTING.md) and relevant [decisions](docs/adr/decisions.md) before acting. Use Brazilian Portuguese for owner communication, technical explanations, approval requests and learning guidance. Keep documentation, identifiers, wire formats, code and authorized conventional commit messages in English.

## Authority

1. Gate 1 and Gate 2 for S1 were approved on 2026-12-27. The owner subsequently authorized Phase 4, S2 (HTTPS, B1 Identity and B2 Catalog) on 2026-12-27. Start with HTTPS and Identity. Keep implementation local. No S3 or later work, deployment or remote creation. The pending S1 implementation review remains required before merge.
2. Gate 1 requires explicit architecture approval. After that perform Phase 2 validation, including all open independent review and changes since preliminary review. Resolve Critical and High findings and stop for implementation approval.
3. Gate 2 requires explicit implementation approval for the identified foundation sprint. Gate 3 starts only that authorized sprint. Every subsequent sprint needs owner authorization. Update state only from verified events.
4. Obtain explicit approval for major design, service boundary, breaking wire changes, major dependencies, destructive data operations, irreversible actions, critical merges, remote pushes and paid infrastructure. Never process real payments, collect card data, enable overages, purchase credits, use separately billed APIs, evade restrictions or expose secrets. No frontend or application AI.
5. Inspect Git status and preserve user changes. No force pushes, shared history rewrites, unrelated branch deletion, unrequested commits or destructive cleanup. Worktrees only when justified. Use only configured subscription access.

## Engineering after approval

- Respect domain ownership. No private cross-service DB access, shared domain entities or network calls inside local transactions. Keep code vertical, strictly typed, readable and small. Reject unexplained `any`, swallowed errors and unnecessary dependencies.
- Validate boundaries and permissions, parameterize SQL, handle connection release and uncertain commits explicitly, use bounded timeouts, graceful shutdown, structured safe logs and correlation. No floating point for money. Never infer exactly-once delivery.
- Keep idempotency, guarded transitions, inbox, durable outcome and outbox atomic where applicable. Respect [HTTP](docs/contracts/http.md) and [message](docs/contracts/messages.md) contracts. Do not redefine shared schemas or ownership independently.
- Define tests before changing behavior. Run relevant unit, real integration, compatibility, E2E, concurrency, failure and performance checks after authorization. Require lint, strict type checking, build, security review and updated evidence. Never disable tests, invent executions or claim an unmeasured benchmark.
- Critical work includes auth, authorization, security, payments, distributed transactions, stock races, consistency and destructive migrations. Require independent review and resolve serious findings before merge. Same-family review remains internal. Mark missing evidence UNVERIFIED and implemented work awaiting review IMPLEMENTED_PENDING_REVIEW.

## Coordination

The owner pinned S1 to OpenAI Codex GPT-6.3 Astra xhigh. No model downgrade or provider substitution. Keep the [S1 checkpoint](docs/handoffs/S1.md) current. On exhaustion pause for the same model to return. Other routing and fallback instructions are suspended. Give each worker ID, objective, role, preferred model and effort, phase, dependencies, context, exclusive allowed files, acceptance criteria, future checks and output. Only one writer per file. The lead resolves contradictions. Record provider and executed model separately from preferences. Before switching an unfinished task, follow the [handoff protocol](docs/handoffs/README.md). Update state, tasks and reviews at each boundary. Report task, phase, sprint, actual provider and model, requested effort, status, files, work, evidence, review, blockers and next action. For rerouting add old and new models, reason, quota group if known and handoff path.

For each sprint closeout explain a trade-off, reproduce a failure and propose a debugging exercise. Done requires accepted scope, green applicable checks, independent critical review, documentation, evidence and an unrelated-change check.

## Default project skills

Project-scoped skills are installed in `.agents/skills/` (Antigravity and Codex) and `.claude/skills/` (Claude Code), and are active by default from now on. Existing SagaShop Authority gates, `MODEL_ROUTING.md` pins, Brazilian Portuguese owner communication, and domain/security rules always take precedence if any skill rule conflicts.

- **i-have-adhd** (`.agents/skills/i-have-adhd/SKILL.md`): Always-on response shape for owner communication (still in Brazilian Portuguese). Lead with the answer or next action, number multi-step tasks, end with one concrete next step, restate progress each turn, use concrete time units, highlight what now works, report errors matter-of-factly (location, cause, fix), cap lists at 5 items per group without dropping required completeness, and omit preamble/recap/filler closers. Turn off only if the user says `"stop adhd mode"` or `"normal mode"`.
- **ponytail** (`.agents/skills/ponytail/SKILL.md` plus `ponytail-review`, `ponytail-audit`, `ponytail-debt`, `ponytail-gain`, `ponytail-task-to-pr`, `ponytail-help`): Always-on minimal-diff engineering discipline. Solve the full task with the smallest complete change, reuse existing repo helpers and platform primitives first, avoid unrequested abstractions or dependencies, never cut validation/security/tests, and note skipped checks or residual risks concisely.
- **superpowers** (`.agents/skills/using-superpowers/SKILL.md` and companion workflow skills): Default engineering methodology for brainstorming, planning, TDD, systematic debugging, code review, parallel agents, worktrees, and verification before completion, bounded by SagaShop's approval gates and routing rules.
- **graphify** (`.agents/skills/graphify/SKILL.md`, `.agents/rules/graphify.md`): When `graphify-out/graph.json` exists, query the knowledge graph (`graphify def`, `callers`, `callees`, `query`, `path`, `explain`, `section`) before broad grep or file reads, and refresh it with `graphify update .` after code changes.
- **onp-spec-driven** (`.agents/skills/onp-spec-driven/SKILL.md`, `.spec/`, `onpspec.config.json`): Default spec-anchored workflow for specifying, planning, executing, and auditing new features with executable test proof (`node .agents/skills/onp-spec-driven/scripts/onp-spec.mjs`), without overriding existing SagaShop sprint governance.
- **impeccable** (`.agents/skills/impeccable/SKILL.md`, `.agent/skills/impeccable/SKILL.md`): Default skill for any frontend/UI design, critique, audit, polish, accessibility, or design-system task (not for backend-only work).

## Handoff entre PCs
- Quando eu disser **"encerrar sessão"**, atualize o `HANDOFF.md` (estado atual, próximo passo, arquivos em foco, decisões técnicas e pendências de ambiente sem segredos), faça commit e `git push` na branch atual.
- Quando eu disser **"retomar sessão"**, rode `git pull`, leia o `HANDOFF.md` e o `git log -1 --stat`, resuma onde paramos e aguarde confirmação antes de editar código.

# Model routing and evidence

## Active S1 override

On 2026-12-27 the owner approved F1–F4 and required the current OpenAI Codex `gpt-6.3-astra` at xhigh for all ongoing work. Do not reduce effort, use cheaper models or transfer GPT work to another provider. Save progress in [S1](docs/handoffs/S1.md) or [S2](docs/handoffs/S2.md) as applicable and pause if the five-hour allowance runs out. Resume on the same route when available. The prior external review authorizations covered Phase 2 Markdown only. Independent implementation review stays pending. The fallback plans and time-based allocation changes below are historical and suspended.

On 2026-12-27 the owner declined the proposed Gemini Neon xhigh exception via Antigravity for S1 review and recheck. Record only the [internal Codex review](docs/reviews/s1.md#s1-implementation-review). No external reviewer received S1 implementation files.

On 2026-12-27 the owner authorized S2 starting with HTTPS and Identity. The same OpenAI Codex route executed HTTPS, B1 and B2 on `gpt-6.3-astra` at xhigh. No delegation, provider change or external implementation review took place during implementation.

On 2026-12-28 (`America/Sao_Paulo`, past the `2026-12-28 00:00 UTC` boundary) the owner selected and explicitly authorized Antigravity Gemini Carbon (High) (`C-high`, effort `high`) to inspect the S2 source files and execute technical review [S2-INT](docs/reviews/s2.md#s2-technical-review), recorded in the [S2 handoff](docs/handoffs/S2.md#route-transfer-and-s2-int-record). Per owner decision, `S2-INT` is classified as an authorized technical review rather than formal critical sign-off; independent critical reviews `S1-REV` and `S2-REV` (on route `O` or `N`) remain pending and required before merge.

On 2026-12-28 (`America/Sao_Paulo`) the owner explicitly authorized independent critical review [S1-REV](docs/reviews/s1.md#s1-rev-independent-review) via Antigravity on preferred route Claude Opus 5.5 (High) (`O-high`, effort `high`), including sharing S1 implementation files in a separate thread. This authorization supersedes the 2026-12-27 external-review deferral for `S1-REV` only; it does not lift the OpenAI Codex `gpt-6.3-astra` xhigh pin for implementation work and does not authorize S8 or any other sprint. Execution began on Antigravity Claude Opus 5.5 (High) (`O-high`, effort `high`) and, after a server restart mid-review, was switched by the owner to Antigravity Gemini Neon (XHigh) (`N-xhigh`, effort `xhigh`) to complete verification and record the **PASS WITH FINDINGS** verdict (0 Critical, 0 High, 3 Medium, 4 Low). Both executed routes are independent of the Codex implementer. Independent critical reviews `S2-REV` through `S7-REV` remain pending and required before merge.

On 2026-12-28 (`America/Sao_Paulo`), following Antigravity Claude Opus 5.5 quota exhaustion and completion of `S1-REV`, the owner explicitly authorized independent critical review [S2-REV](docs/reviews/s2.md#s2-rev-independent-review) via Antigravity on Gemini Neon (XHigh) (`N-xhigh`, requested and executed effort `xhigh`), including sharing S2 implementation files in the same review thread. This authorization covers `S2-REV` only; it does not lift the OpenAI Codex `gpt-6.3-astra` xhigh pin for implementation work and does not authorize `S3-REV`–`S7-REV` or `S8`. Antigravity Gemini Neon (XHigh) (`N-xhigh`, independent of the Codex implementer and distinct from `S2-INT`'s `C-high` route) completed verification and recorded **PASS WITH FINDINGS** (0 Critical, 0 High, 1 Medium, 4 Low; `S2-F1`–`S2-F4` resolved). Independent critical reviews `S3-REV` through `S7-REV` remain pending and required before merge.

On 2026-12-28 (`America/Sao_Paulo`), following completion of `S1-REV` and `S2-REV`, the owner explicitly authorized independent critical review [S3-REV](docs/reviews/s3.md#s3-rev-independent-review) via Antigravity on Gemini Neon (XHigh) (`N-xhigh`, requested and executed effort `xhigh`), including sharing S3 implementation files in the same review thread. This authorization covers `S3-REV` only; it does not lift the OpenAI Codex `gpt-6.3-astra` xhigh pin for implementation work and does not authorize `S4-REV`–`S7-REV` or `S8`. Antigravity Gemini Neon (XHigh) (`N-xhigh`, independent of the Codex implementer) completed verification and recorded **FAIL** (0 Critical, 2 High: `S3-REV-1` `@shop/service-io` pre-body admission/probes/router errors and `S3-REV-2` S2↔S3 integration blockers; 2 Medium; 3 Low). Independent critical reviews `S4-REV` through `S7-REV` remain pending and required before merge.

On 2026-12-28 (`America/Sao_Paulo`), following completion of `S1-REV`–`S3-REV`, the owner explicitly authorized independent critical review [S4-REV](docs/reviews/s4.md#s4-rev-independent-review) via Antigravity on Gemini Neon (XHigh) (`N-xhigh`, requested and executed effort `xhigh`), including sharing S4 implementation files in a new thread. This authorization covers `S4-REV` only; it does not lift the OpenAI Codex `gpt-6.3-astra` xhigh pin for implementation work and does not authorize `S5-REV`–`S7-REV` or `S8`. Antigravity Gemini Neon (XHigh) (`N-xhigh`, independent of the Codex implementer) completed verification and recorded **PASS WITH FINDINGS** for S4 scope (0 Critical, 0 High, 1 Medium: `S4-REV-1` `prefetch(8)` vs 2-permit `handler` slot disconnect/backoff collapse; 3 Low: `S4-REV-2`–`S4-REV-4`), while noting that merge remains blocked by open High findings `S3-REV-1` and `S3-REV-2`. Independent critical reviews `S5-REV` through `S7-REV` remain pending and required before merge.

On 2026-12-28 (`America/Sao_Paulo`), following completion of `S1-REV`–`S4-REV`, the owner explicitly authorized independent critical review [S5-REV](docs/reviews/s5.md#s5-rev-independent-review) via Antigravity on Gemini Neon (XHigh) (`N-xhigh`, requested and executed effort `xhigh`), including sharing S5 implementation files in a new thread. This authorization covers `S5-REV` only; it does not lift the OpenAI Codex `gpt-6.3-astra` xhigh pin for implementation work and does not authorize `S6-REV`, `S7-REV` or `S8`. Antigravity Gemini Neon (XHigh) (`N-xhigh`, independent of the Codex implementer) completed verification and recorded **PASS WITH FINDINGS** for S5 scope (0 Critical, 0 High, 0 Medium, 4 Low: `S5-REV-1`–`S5-REV-4`; Phase 2 Reminder #2 verified), while noting that merge remains blocked by open High findings `S3-REV-1` and `S3-REV-2` and open Medium findings including `S4-REV-1`. Independent critical reviews `S6-REV` and `S7-REV` remain pending and required before merge.

### S3-RECHECK

2026-12-29 · Phase 4 · S3. Requested Antigravity `gemini-4-neon` with `thought_level=xhigh`. T3 recorded `gemini-4-neon-xhigh` for the interrupted run. It returned no verdict. After the provider handoff, the owner requested continuation. The resumed runtime reported OpenAI Codex `gpt-6.3-astra` with `reasoningEffort=xhigh`. The [fresh checks](docs/reviews/s3.md#s3-recheck) count as internal because Codex implemented 1A–3B. Gemini Neon's earlier [3B checkpoint](docs/handoffs/S3-REV-FIX.md#completed-checkpoints) is separate. No additional agent or fallback was invoked. Quota group and independent verdict remain **UNVERIFIED**.

The owner reported that Gemini had no remaining allowance for S3-RECHECK and only GPT capacity was available. No quota balance or reset time was independently verified. On 2026-12-29 the owner [accepted the internal GPT review](docs/reviews/s3.md#owner-decision) at `766c46b` and waived independent rechecking solely for `S3-REV-1` and `S3-REV-2`. Both are **CLOSED**. The [review rule](AGENTS.md#engineering-after-approval) remains in force for all other work.

### S3 Medium review

2026-12-29 · Phase 4 · S3. The owner requested GPT for [S3-REV-3 and S3-REV-4](docs/reviews/s3.md#s3-medium-review). The project profile specified OpenAI Codex `gpt-6.3-astra` at `xhigh` and the runtime reported that same model and effort. This was an internal review without delegation. It confirmed both findings at `766c46b`. The S3-RECHECK exception applies only to the two High findings.

### S3 Medium corrections

2026-12-29 · Phase 4 · S3. The owner requested GPT to correct [`S3-REV-4` first, then `S3-REV-3`](docs/reviews/s3.md#s3-medium-corrections). The project profile requested OpenAI Codex `gpt-6.3-astra` at `xhigh`. The runtime reported OpenAI Codex `gpt-6.3-astra` at `xhigh`. Implementation and checks ran locally without delegation or provider changes.

### S3 Medium recheck

2026-12-29 · Phase 4 · S3. The owner requested GPT to review the local corrections. The project profile specified OpenAI Codex `gpt-6.3-astra` at `xhigh`. The runtime reported OpenAI Codex `gpt-6.3-astra` at `xhigh`. The [recheck](docs/reviews/s3.md#s3-medium-recheck) is internal because the same model implemented the changes. No delegation or provider switch occurred.

### S3-REV-3 residual correction

2026-12-29 · Phase 4 · S3. The owner authorized the [remaining S3-REV-3 correction](docs/reviews/s3.md#s3-rev-3-residual-correction). The project profile requested OpenAI Codex `gpt-6.3-astra` at `xhigh`. The runtime reported OpenAI Codex `gpt-6.3-astra` at `xhigh`. Local implementation and verification used no delegation or provider change.

### S3 Medium independent verification

2026-12-29 · Phase 4 · S3. The owner requested Gemini for independent verification of `S3-REV-3` and `S3-REV-4`. T3 requested Antigravity `gemini-4-neon` at `thought_level=xhigh` and recorded execution on `gemini-4-neon-xhigh` (Gemini Neon XHigh). The reviewer worked in isolated copies of the candidate over `766c46b`. The [independent PASS](docs/reviews/s3.md#s3-medium-independent-verification) covers the residual pg-pool race and uncertain commits. The earlier High waiver does not apply.

The owner then authorized local recording on OpenAI Codex `gpt-6.3-astra` at `reasoningEffort=xhigh`. Codex ran on that model and effort, rebuilt the workspace with `pnpm check` (193/193 tests) and committed the reviewed sources and seven regression cases as `49524a41be3147b292c64aec60cc6e8f26c2f45d`. Both Medium findings are **CLOSED** within the [verified scope](docs/reviews/s3.md#s3-medium-independent-verification). Merge requirements are unchanged.

### S3 Low corrections

2026-12-29 · Phase 4 · S3. The owner authorized [S3-REV-5 and S3-REV-7](docs/reviews/s3.md#s3-low-corrections) only. The delegated implementation task requested OpenAI Codex `gpt-6.3-astra` at `xhigh`. The implementation worker ran on OpenAI Codex `gpt-6.3-astra` at `xhigh`. Local checks are internal.

### S3 Low independent verification

2026-12-29 · Phase 4 · S3. Antigravity Gemini Neon XHigh (`N-xhigh`) [independently reviewed the initial corrections](docs/reviews/s3.md#s3-low-independent-verification) over `9bde4df`. `S3-REV-5` received **PASS** with a clean local rebuild and commit required for closure. `S3-REV-7` received **FAIL** because active keep-alive sockets could outlast the shutdown deadline.

The [keep-alive correction](docs/reviews/s3.md#s3-rev-7-keep-alive-correction) and clean rebuild ran on the requested OpenAI Codex `gpt-6.3-astra` at `xhigh`. These checks are internal.

### S3 Low independent recheck

2026-12-29 · Phase 4 · S3. The owner authorized the independent recheck of the fixes implemented by OpenAI Codex `gpt-6.3-astra` at `xhigh`. T3 requested `gemini-4-neon` and recorded execution on Antigravity Gemini Neon XHigh (`gemini-4-neon-xhigh`). The [final recheck](docs/reviews/s3.md#s3-low-independent-recheck) returned **PASS** for `S3-REV-7` and confirmed **PASS** without regression for `S3-REV-5`. The S4–S7 suites were not run for these fixes.

The owner authorized commit and push. OpenAI Codex ran on the requested `gpt-6.3-astra` at `xhigh` and committed the reviewed sources and regression tests unchanged. `S3-REV-5` and `S3-REV-7` are **CLOSED** at `fd8c44b1ea05270a9bb968d8283d6a94e57a05c5`. Closure uses the recorded local and independent checks. `S3-REV-6` remains **OPEN** for S8.

## Planning snapshot

Snapshot taken on 2026-12-27 before 21:00 America/Sao_Paulo. Planning profile `CODEX_PRIORITY_MULTI_PROVIDER`. The owner-reported reset corresponds to 2026-12-28 00:00 UTC. This is a scheduling boundary, not evidence of renewal.

## Verified capabilities

T3 reported active Codex and Antigravity instances with child tasks and cross-provider delegation. Direct Claude, Cursor, OpenCode, Copilot, fx, Kiro, Muse and Pi instances were disabled. No separate Anthropic account is assumed. Native Codex capacity was four concurrent slots including the parent. Native parallel design responses and asynchronous T3 cross-provider completions were observed. T3 supports cancellation, incremental reads, shared or prepared Git worktree isolation and batch thread creation (limit 20 for batch creation, not a concurrency guarantee). Git listed a single worktree. No separate checkout was created. Shared read-only contributions avoid divergent copies of uncommitted design documents.

| Alias | Catalog identifier and option | Actual use in this planning cycle |
| --- | --- | --- |
| A | Codex `gpt-6.3-astra`, reasoningEffort low / medium / high / xhigh / max / ultra / persistent. A defaults here to xhigh, mapping Very High. | Parent confirmed xhigh on default tier. Three native children inherited this route for domain/performance, transactions/data and security. No per-child usage reading. |
| O | Antigravity `claude-opus-5-5`, thought_level low / medium / high | P1-REV and P2-CHECK completed as `claude-opus-5-5-high`. P2-ARCH was interrupted on the same route. |
| S | Antigravity `claude-sonnet-5-5`, low / medium / high | P1-API completed as `claude-sonnet-5-5-high` |
| N | Antigravity `gemini-4-neon`, low / medium / high / xhigh. Extra maps to xhigh. | P1-INF, the reassigned P2-ARCH and P2-RECHECK completed as `gemini-4-neon-xhigh` |
| C | Antigravity `gemini-4-carbon`, low / medium / high | P1-DB completed as `gemini-4-carbon-high` |
| H | Antigravity `gemini-helium`, low / medium / high / xhigh | P1-QA and P1-CHECK completed as `gemini-helium-high` |
| D | Antigravity `gemini-4-hydrogen`, low / medium / high / xhigh | P1-DOC completed as `gemini-4-hydrogen-medium` |

Antigravity uses `thought_level`. No independent Thinking switch was advertised. Other Codex IDs shown by T3 included `gpt-6.2-sol`, `gpt-6.1-terra` and `gpt-6-luna`. The native catalog also listed `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol` and `gpt-5.6-luna`. These were not used. Catalog visibility does not guarantee a turn or allowance.

The catalog exposed `gemini-pro-orchestrator-neon` and `gemini-pro-orchestrator` with no planner or executor controls. Cross-invocation of Codex, selectable workers, separate execution limits and parallelism inside those models are unverified. Direct T3 delegation was used to retain the requested roles. If future support is verified, preferred planner → executor pairs are maximum O → S, balanced N-high → S, Gemini-only N-xhigh → H-high, economy C-high → H-medium/high and documentation C-medium → D-medium. Never assume nested permission or use an orchestrator when its required quota is unavailable.

## Phase 2 review routing

On 2026-12-27, following the interrupted Claude review, the owner authorized Gemini Neon via Antigravity to inspect the same project Markdown for P2-ARCH and associated correction checks only. The fallback request used `gemini-4-neon` with `thought_level=xhigh`. Antigravity confirmed `gemini-4-neon-xhigh` for both P2-ARCH and P2-RECHECK. The general review returned HOLD. A separate correction review returned PASS at design level and closed all six findings. No additional billing or future implementation access was authorized.

On 2026-12-27 the owner approved architecture validation only. A separate native Codex reviewer on the inherited Astra xhigh route checked Sonnet's contract contribution (P2-WIRE). It is internal to the Codex architecture team. Automatic permission review first blocked sharing local documents externally. The owner then explicitly authorized sharing project Markdown with Claude Opus 5.5 via Antigravity for Phase 2 review and correction checks. This does not grant standing permission for future source code, credentials or subsequent sprints.

The refreshed T3 catalog confirmed `claude-opus-5-5` with high as the highest available thought level on Antigravity. P2-ARCH stopped without a verdict on `claude-opus-5-5-high`. Antigravity reported exhaustion of its five-hour third-party allowance. Suspend affected Claude routes. The provider reported 4 h 27 min 35 s remaining at failure. Do not infer a reset or switch to Sonnet. The [handoff](docs/handoffs/P2-ARCH.md) records the transfer to Gemini Neon. P2-CHECK completed as `claude-opus-5-5-high` for the new contract and recovery corrections. See the [Phase 2 record](docs/reviews/phase-2.md) for outcomes. Both use the same local documents in read-only review roles. The lead retains all file ownership.

## Work allocation

Before the reported boundary prefer A for architecture, coordination, DDD, transactions, data, security, performance and consolidation. O challenges the design, S proposes contracts, N evaluates infrastructure, C validates backend details, H specifies tests, D organizes docs. Soft planning target Codex / Claude / Gemini 75 / 15 / 10. No token accounting or artificial quota consumption.

After the boundary end the temporary profile and check actual renewal separately. Normal target 20 / 35 / 45 subject to availability. Prefer verified Antigravity orchestration for coordination if useful. A leads architecture and security, A-high leads delivery and DB, O handles domain, distributed systems and independent review, S handles backend, N-high handles performance, N-xhigh infrastructure, C-high backup, H-high QA, D-medium writing. A percentage is a routing preference only.

## Fallback order

Recheck live capabilities, billing and suitability, preserve state and follow [handoff](docs/handoffs/README.md) before transferring unfinished work. S and O use high, N xhigh, C and H high, D medium unless overridden. This table never expands the approval gate.

| Role | Primary → first → second |
| --- | --- |
| Architecture | A → O → N |
| Review of Codex architecture | O → N → A internal only |
| Distributed systems | O → A → N |
| Complex implementation | S → C → A-high |
| Routine implementation | S → H → A-medium |
| Database | A-high → O → N |
| Security | A → O → N |
| Infrastructure | N → A-high → S |
| Technical lead | A-high → C → O |
| Tests | H → S → A-medium |
| Documentation | D → H → A-low |
| Code review | O → A-high → N, filtering by author |

For Claude-authored changes prefer A then N. For Gemini-authored changes prefer A then O. Mark same-family review internal. Record provider diversity separately from family diversity. If a qualified independent reviewer is absent, defer critical merge and preserve open work.

## Capacity and failures

No T3 quota endpoint was exposed. The local Antigravity usage check failed because CLI state initialization required a writable directory. Codex login verified the ChatGPT route only. No quota balance, group independence, overage setting or reset was inferred. Treat Codex, Antigravity Claude and Antigravity Gemini as candidate pools only. Use subscription routes only. Never use credits, priority billing or separately billed APIs.

- Check São Paulo time at safe boundaries. If past the reported deadline switch allocation and record renewal as unknown until confirmed. Only with reliable normal-profile readings use >40% normal, 20–40% conservation and <20% critical. Provider-confirmed exhaustion overrides estimates.
- Rate limit → respect Retry-After with bounded attempts. Exhaustion → stop affected routes. Authentication failure → stop that provider and notify the owner. Missing model → use an eligible authorized fallback. Context limit → save handoff, compact and resume. Tool error → diagnose separately from quota.
- Codex exhausted early → preserve all work, O leads design and security, N data and infrastructure, C lead and performance, S contracts, H QA and D writing. Choose reviewer by authorship. Claude exhausted → stop affected Claude routes, A leads design, data and security, N independent review of Codex, C complex work, H routine work and QA, D docs. Soft target 40% Codex and 60% Gemini.
- Gemini exhausted → use Codex and available Claude directly, A-high infrastructure, S QA, A-low writing, no Gemini-dependent orchestration. Antigravity exhausted → Codex only with independent review pending. If only Gemini remains, N handles critical analysis, C lead, H QA, D docs. Postpone work without a suitable model. If none remain, checkpoint, inform the owner and suspend. No repeated quota probes.

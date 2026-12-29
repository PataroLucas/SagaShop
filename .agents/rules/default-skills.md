---
trigger: always_on
description: Activate the six default SagaShop project skill suites (i-have-adhd, ponytail, superpowers, graphify, onp-spec-driven, impeccable) while preserving SagaShop governance.
---

## Default project skills

The following installed workspace skills in `.agents/skills/` are active by default in SagaShop. SagaShop Authority gates, `MODEL_ROUTING.md` pins, Brazilian Portuguese owner communication, and security/domain constraints take precedence if any rule conflicts.

1. **i-have-adhd** (`.agents/skills/i-have-adhd/SKILL.md`): Always-on output formatting for owner replies (in Brazilian Portuguese): lead with the answer or next action, number multi-step work, end with one concrete next step, restate progress each turn, give concrete time estimates, show what now works, state errors plainly (location, cause, fix), cap lists at 5 items per group without dropping required completeness, and skip preamble/recap/filler closers. Disable only if the user says `"stop adhd mode"` or `"normal mode"`.
2. **ponytail** (`.agents/skills/ponytail/SKILL.md`): Always-on minimal-diff discipline — solve the complete problem with the least new code, reuse repo helpers and platform primitives first, avoid speculative abstractions or dependencies, keep security/validation/tests intact, and note skipped checks or residual risks briefly.
3. **superpowers** (`.agents/skills/using-superpowers/SKILL.md`): Check and follow the matching workflow skill (`brainstorming`, `writing-plans`, `executing-plans`, `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `requesting-code-review`, `receiving-code-review`, etc.) before acting, within SagaShop's approval gates.
4. **graphify** (`.agents/skills/graphify/SKILL.md`): Follow `.agents/rules/graphify.md` whenever `graphify-out/graph.json` exists, and refresh with `graphify update .` after code edits.
5. **onp-spec-driven** (`.agents/skills/onp-spec-driven/SKILL.md`): Use for specifying, planning, executing, and auditing new features anchored in `.spec/` and `onpspec.config.json`.
6. **impeccable** (`.agents/skills/impeccable/SKILL.md` / `.agent/skills/impeccable/SKILL.md`): Use for any frontend/UI design, critique, audit, polish, accessibility, or design-system work.

# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists — it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`** — read ADRs that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (most repos):

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context repo (presence of `GLOSSARY-MAP.md` at the root):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## This repo: single-context

`GLOSSARY.md` + `docs/adr/` at the repo root are the only domain sources — the `packages/{plugin,shared,webui}` workspace is one context, not three. Do not look for per-package `GLOSSARY.md` or `src/<context>/docs/adr/`; they don't exist.

Extra conventions that matter here:

- **范式文档**: `docs/*-pattern.md` (development / store / config / instruction / message-send / help-output / webui-config) 是分层与生命周期的硬约束来源, 进某个子系统前先读对应那篇。
- **ADR 编号不连续**: `docs/adr/` 现有 0001、0003–0017 (0002 已不存在)。引用 ADR 时必须用**真实存在的编号**, 不要按序号推断或补写缺失编号。
- **`AGENTS.md` 是唯一指令源**: 它只做导航与速查, 范式细节在 `docs/`, 术语在 `GLOSSARY.md`。三者冲突时以更细的那层为准 (`docs/` > `AGENTS.md`)。

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders) — but worth reopening because…_

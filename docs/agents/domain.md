# Domain Docs

How domain documentation is laid out in this repo, for agents and engineering skills that read it before working on the code. The skills themselves are not part of this repo.

## Before exploring, read these

- **`AGENTS.md`** at the repo root — architecture, invariants and the names the code uses. This is a single-context repo with no separate glossary file (`CONTEXT.md` and `PRODUCT.md` were removed in #651).
- **`docs/adr/`** — the architecture decision records. Read the ones that touch the area you are about to change. `docs/adr/README.md` indexes them.
- **`docs/architecture/`** — reference docs for how each subsystem works today. `docs/index.md` lists every doc.
- **`docs/architecture/product-surface-map.md`** — what ships: each screen mapped to its code.

## File structure

```text
/
├── AGENTS.md                      ← architecture, invariants, vocabulary
├── docs/
│   ├── index.md                   ← map of every doc
│   ├── adr/
│   │   ├── README.md
│   │   ├── ADR-001-nodejs-sidecar-for-claude-sdk.md
│   │   ├── …
│   │   └── ADR-010-sandboxed-html-artifact-canvas.md
│   ├── architecture/              ← subsystem reference docs
│   └── development/               ← setup, CI, release and operations guides
└── src/
```

ADR files are named `ADR-NNN-<slug>.md` with a three-digit number. List them with `ls docs/adr/`.

## Use the code's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the name the code and `AGENTS.md` use for it. If you can't find the concept in either, you are probably inventing language the code does not use; reconsider.

## Flag ADR conflicts

If your output contradicts an existing ADR, say so explicitly rather than silently overriding it:

> _Contradicts ADR-005 (SQLite for local database) — but worth reopening because…_

Check the ADR's Status section first: a superseded ADR (ADR-004 by ADR-008, ADR-007 by ADR-010) no longer binds, and an amended or partly reverted one (ADR-001, ADR-003, ADR-005) binds only as amended. A decision that replaces an ADR gets a new ADR, and the old one's Status and the `docs/adr/README.md` table say what superseded it.

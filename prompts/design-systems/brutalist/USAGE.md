# Brutalist / experimental — Are.na / Yale Usage

Design-system package guide.

## Read order

1. Read this file for the package contract.
2. Read `DESIGN.md` for visual intent and constraints.
3. Paste `tokens.css` into the first artifact `<style>` block before writing component CSS.

## Do

- Preserve the canonical token names exactly so cross-brand switching stays reliable.
- Use `var(--accent)` for primary actions, links, and one clear focal element.
- Keep raw colour values out of component CSS — reference tokens only.

## Avoid

- Raw hex outside the copied `:root` block.
- Redefining or overriding token values independently of `tokens.css`.
- Over-using the accent — at most one or two visible uses per view.

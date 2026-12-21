# Contributing to Feynest

Thank you for your interest in contributing! Here's how to get started.

## Development Setup

This workspace uses `pnpm`. Please use `pnpm` commands in examples and keep `pnpm-lock.yaml` as the canonical lockfile.

```bash
git clone https://github.com/jshreyansh/feynest.git
cd feynest
pnpm install
pnpm dev
```

## Workflow

1. Fork the repository and create a feature branch from `main`.
2. Make your changes with clear, atomic commits.
3. Run type checking before submitting:

```bash
pnpm typecheck
pnpm build
```

4. Open a Pull Request against `main`.

Do not add `package-lock.json` files back to the repo as part of routine dependency changes.

## Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add new feature
fix: resolve bug
docs: update documentation
refactor: restructure code without behavior change
```

## Code Style & Design System (v1.0 — Quiet Surface System)

- TypeScript strict mode, 2-space indentation, Zustand for state management
- **Read [`docs/design-system/README.md`](docs/design-system/README.md) before changing UI.**
  Our Quiet Surface design system (machine-readable tokens in [`docs/design-system/tokens.json`](docs/design-system/tokens.json)) is enforced so every contributor and PR compounds consistency automatically:
  - Reuse Foundation primitives from [`src/components/ui/parts.tsx`](src/components/ui/parts.tsx) (`Button`, `IconButton`, `TextInput`, `Dropdown`, `Switch`, `Checkbox`, `Segmented`, `Modal`, `StatusChip`, `PanelHeader`, `EmptyState`, etc.) rather than native `<select>` or bespoke CSS copies.
  - Use Tier 2 semantic CSS variables from `src/index.css` (using `--status-*-ink` for readable status text and `--status-*` for graphical marks) — never introduce hardcoded `#hex` colors in feature stylesheets or components.
  - Follow the **Golden Opacity Rule**: `.tc-float` / `--chrome-glass` is for floating chrome only (never nested); every reading/working pane is 100% opaque `.tc-pane` (`--surface-pane`) in both Dark and Light themes, preserving transparent Grid browser projection apertures and user-chosen Manager chat wallpaper.
  - Run `pnpm test` before opening a PR — [`tests/design-system-guardrails.test.ts`](tests/design-system-guardrails.test.ts) automatically checks CSS↔token parity, WCAG AA contrast, and design-system regressions.

## Reporting Issues

Open an issue at [github.com/jshreyansh/feynest/issues](https://github.com/jshreyansh/feynest/issues) with:

- Steps to reproduce
- Expected vs actual behavior
- OS and Node.js version

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).

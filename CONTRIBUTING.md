# Contributing to `cronvet`

Thank you for helping make scheduled jobs safer for every developer!

`cronvet` is designed to be easy to contribute to—most contributions fall into one of two self-contained plugin types:
1. **Platform Extractors** (`src/extractors/`): scan a new config format (e.g., Kubernetes `CronJob`, GitLab CI, AWS EventBridge, Render, Fly.io, Supabase `pg_cron`, systemd timers, Celery Beat).
2. **Lint Rules** (`src/rules/`): catch a new real-world cron scheduling bug or platform pitfall.

## Local Setup

```bash
git clone https://github.com/DankOMaster/cronvet.git
cd cronvet
npm install
npm test
```

## Development Rules

- **Zero runtime dependencies:** `cronvet`'s core package has zero runtime dependencies. Please do not add runtime dependencies without discussing it in an issue first.
- **Test everything:** Every new extractor, rule, or bug fix must include focused unit tests in `tests/`.
- **Typecheck & build cleanly:** Run `npm run typecheck && npm run build && npm test` before opening a PR.

## Adding a Platform Extractor

1. Create `src/extractors/<platform>.ts` implementing the `Extractor` interface from `src/types.ts`.
2. Register it in `src/extractors/index.ts`.
3. Add unit tests covering valid schedules, edge cases, comments, and accurate line numbers in `tests/extractors.test.ts`.
4. Document the platform in `README.md`.

## Adding a Lint Rule

1. Create `src/rules/<rule-name>.ts` implementing the `LintRule` interface from `src/types.ts` with the next `CVxxx` rule code.
2. Register it in `src/rules/index.ts`.
3. Add tests proving both positive detections (real bugs caught) and negative cases (no false positives) in `tests/rules.test.ts`.
4. Add the rule to the rule table in `README.md`.

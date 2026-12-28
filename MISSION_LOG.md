# Open Source Mission Log — `cronvet`

Tracking progress toward qualifying for **Anthropic's Claude for Open Source** and **OpenAI's Codex for Open Source** programs.

> All numbers in this log are verified real metrics—never estimated or fabricated.

---

## 1. Project Development & Releases (`cronvet`)

| Version | Date | Highlights | Tests Passing |
| :--- | :--- | :--- | :---: |
| `v0.1.0` | 2026-12-24 | Initial GitHub Release (`v0.1.0` / `v0`): zero-dep cron parser, IANA DST transition simulator, 6 platform extractors, 6 lint rules (`CV001`–`CV006`), reusable GitHub Action, Impeccable HTML report, `expectCron` test helper | 34 / 34 |
| `v0.2.0` | 2026-12-24 | Added `.cronvetrc.json` / `cronvet.config.json` config + exclude globs, `CV007` (`duplicate-schedule`) rule, `--format markdown`, and automatic `$GITHUB_STEP_SUMMARY` in `action.yml` | 37 / 37 |
| `v0.3.0` | 2026-12-24 | Added PostgreSQL / Supabase `pg_cron` SQL extractor (`*.sql`), inline `cronvet-ignore` comment suppressions (`#`, `//`, `--`, `/* */`), and SARIF 2.1.0 output (`--format sarif` + `sarif-file` in `action.yml`) | 44 / 44 |
| `v0.4.0` | 2026-12-24 | Added Netlify Scheduled Functions extractor (`netlify.toml`), `CV008` (`uneven-step`) rule, `cronvet init` CLI config scaffold, and `--fail-on <error\|warning\|info\|none>` | 53 / 53 |
| `v0.5.0` | 2026-12-25 | Merged AWS EventBridge (`@Mouradd74`, PR #6) & Unix crontab (`@stefanraito`, PR #7) extractors (10 platforms), added `CV009` (`wildcard-minute-trap`), `cronvet list` inventory CLI (`--platform`, `pretty`/`json`/`markdown`), GitHub Action `version` input, and `.github/workflows/publish.yml` (`@dankomaster/cronvet@0.4.0` live on npm; `v0.5.0` ready for OTP publish) | 65 / 65 |
| `v0.6.0` | 2026-12-25 | Merged HashiCorp Nomad ([PR #10](https://github.com/DankOMaster/cronvet/pull/10), closes #9), Terraform ([PR #11](https://github.com/DankOMaster/cronvet/pull/11), closes #8), Serverless Framework ([PR #12](https://github.com/DankOMaster/cronvet/pull/12), closes #2, `@stefanraito`), and Python Celery Beat ([PR #13](https://github.com/DankOMaster/cronvet/pull/13), closes #4, `@HaseebUllahButt`) — now **14 supported platforms** | 93 / 93 |
| `v0.7.0` | 2026-12-26 | Merged Node.js `node-cron`/`Croner` extractor ([PR #14](https://github.com/DankOMaster/cronvet/pull/14), closes #3, `@HaseebUllahButt`, **15 platforms**); expanded `cronvet` into a full schedule toolkit with `window` (maintenance-window simulator), `convert` (cross-platform dialect converter), `stagger` (`--apply` collision auto-staggerer), and `export` (`.ics` calendar, `.csv`, Mermaid Gantt) | 117 / 117 |
| `v0.8.0` | 2026-12-26 | Added git-aware schedule diffing & monthly run-count deltas (`cronvet diff`), execution volume budgeting (`cronvet budget`), and a zero-dependency stdio MCP server (`cronvet mcp` with 7 tools for AI coding agents) | 124 / 124 |

---

## 2. Monthly Repository Metrics Snapshot

| Month | GitHub Stars | Forks | npm Monthly Downloads | Dependent Repos | Unique External Contributors (12m) | Open / Closed Issues |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 2026-12 | 1 | 4 | 0 | 0 | 3 (`@Mouradd74` [PR #6](https://github.com/DankOMaster/cronvet/pull/6), `@stefanraito` [PR #7](https://github.com/DankOMaster/cronvet/pull/7) & [PR #12](https://github.com/DankOMaster/cronvet/pull/12), `@HaseebUllahButt` [PR #10](https://github.com/DankOMaster/cronvet/pull/10), [PR #11](https://github.com/DankOMaster/cronvet/pull/11), [PR #13](https://github.com/DankOMaster/cronvet/pull/13) & [PR #14](https://github.com/DankOMaster/cronvet/pull/14); open PRs [#18](https://github.com/DankOMaster/cronvet/pull/18) & [#19](https://github.com/DankOMaster/cronvet/pull/19)) | 3 / 7 |

---

## 3. Track B — External OSS Contribution Target List (Goal: 100+ Genuine Merged PRs / 12 Months)

**Pace Target:** 2–3 genuine merged PRs per week (~9–10/month = 108–120 merged PRs/year).  
**Quality Rule:** Never open trivial typo/whitespace PRs (Anthropic discounts non-substantive PRs). Focus on **failing regression tests for confirmed bugs, scoped bug fixes, TypeScript type edge cases, CLI UX fixes, and missing edge-case docs/examples**.

### Curated Active Starter Repositories (High Merge Velocity)

| Ecosystem | Repository | Why It's a Strong Fit | Direct Issue Board |
| :--- | :--- | :--- | :--- |
| **TypeScript** | [`honojs/hono`](https://github.com/honojs/hono) | Modular, lightweight, fast maintainer reviews; great for middleware, types & edge-case tests | [Good First Issues](https://github.com/honojs/hono/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **TypeScript** | [`vitest-dev/vitest`](https://github.com/vitest-dev/vitest) | You already use Vitest; great for matcher, reporter & type fixes | [Good First Issues](https://github.com/vitest-dev/vitest/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **TypeScript** | [`drizzle-team/drizzle-orm`](https://github.com/drizzle-team/drizzle-orm) | Frequent small SQL-builder, dialect & TypeScript type bugs | [Good First Issues](https://github.com/drizzle-team/drizzle-orm/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **TypeScript** | [`biomejs/biome`](https://github.com/biomejs/biome) | Active diagnostics, docs & schema issues | [Good First Issues](https://github.com/biomejs/biome/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **Python** | [`pytest-dev/pytest`](https://github.com/pytest-dev/pytest) | Pure Python, super clear test suite & welcoming triage | [Good First Issues](https://github.com/pytest-dev/pytest/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **Python** | [`pydantic/pydantic`](https://github.com/pydantic/pydantic) | Huge ecosystem impact; tracks curated contributor-friendly issues | [Good First / Help Wanted](https://github.com/pydantic/pydantic/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22%2C%22help+wanted%22) |
| **Python** | [`encode/httpx`](https://github.com/encode/httpx) | Clean, compact pure-Python codebase; easy to read end-to-end | [Good First Issues](https://github.com/encode/httpx/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **Python** | [`tiangolo/typer`](https://github.com/tiangolo/typer) | Pure-Python CLI library; clean bug fixes & CLI test PRs | [Good First Issues](https://github.com/tiangolo/typer/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| **Python** | [`Textualize/rich`](https://github.com/Textualize/rich) | Well-tested terminal rendering library with clear scoped issues | [Good First Issues](https://github.com/Textualize/rich/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |

### Repeatable 5-Step External PR Workflow
1. **Filter unassigned issues:** Search `is:issue is:open label:"good first issue" no:assignee -linked:pr` in one target repo.
2. **Read `CONTRIBUTING.md` first** and run the repo's existing test suite locally before editing anything.
3. **Write a failing test first** that proves the exact bug or edge case from the issue.
4. **Make the smallest clean fix** that makes the test pass without breaking existing tests or style rules.
5. **Open a concise PR** linking `Fixes #<issue>`, summarizing root cause + verification, and log the PR & maintainer feedback below.

---

## 4. External Pull Request Ledger

| # | Date | Repository | PR Link | Category (Bug / Test / Docs / Feature) | Status | Maintainer Feedback & Takeaways |
| :---: | :--- | :--- | :--- | :--- | :---: | :--- |
| 1 | 2026-12-24 | `DresdenGman/EPSILON-trading-simulator` | [PR #55](https://github.com/DresdenGman/EPSILON-trading-simulator/pull/55) (Fixes #54) | Bug + Tests | **Merged** | Merged 2026-12-25; verified all 6 acceptance criteria (`packages/core` 56/56 + `apps/lab` 20/20 + `oxlint` 0 errors) |
| 2 | 2026-12-24 | `nazarli-shabnam/devkit` | [PR #190](https://github.com/nazarli-shabnam/devkit/pull/190) (Closes #160) | Bug + Tests | Open | Verified `npm run lint` (0 errors), `npm test` (45/45 suites, 466/466 tests), `require('.')` exits 0, 0 `.map` files in tarball; addressed CodeRabbit review (`sourceRoot` + `fs.existsSync` check) |
| 3 | 2026-12-24 | `valtoryn/warehouse-robotics` | [PR #286](https://github.com/valtoryn/warehouse-robotics/pull/286) (Follow-up to #263) | Tests | **Merged** | Merged by `@bhogesararam23`, who verified tests caught broken `quantity`/`priority`/`limit` checks and suggested #262 or #264 next |
| 4 | 2026-12-24 | `valtoryn/warehouse-robotics` | [PR #289](https://github.com/valtoryn/warehouse-robotics/pull/289) (Fixes #262) | Bug + Tests | **Merged** | Approved & merged by `@bhogesararam23` with all 5 CI checks green; praised claiming #262 first, strict non-string `sku` handling, and reporting Windows-only test findings |
| 5 | 2026-12-24 | `namasteadi/PAM` | [PR #42](https://github.com/namasteadi/PAM/pull/42) (Fixes #34) | Bug + Tests | **Merged** | Merged 2026-12-25; disabled Slack, Jev, web search & web alerts (including `*_FILE` secret settings) in `tests/conftest.py` before `pam.config` import (`64 / 64` offline tests pass) |
| 6 | 2026-12-24 | `ActuallySeamless/Wheelshift` | [PR #28](https://github.com/ActuallySeamless/Wheelshift/pull/28) (Fixes #11) | Tests | Open | Claimed #11 first; added synthetic `ZipFile` tests for duplicate ZIP members & ambiguous `.data/` normalized paths (`33 / 33` tests + `ruff check` + `ruff format --check` pass) |
| 7 | 2026-12-24 | `valtoryn/warehouse-robotics` | [PR #290](https://github.com/valtoryn/warehouse-robotics/pull/290) (Fixes #264) | Bug + Tests | **Merged** | Merged 2026-12-25; added module-level `_finite_number` validation in `coordinator_charging.py` (preserving 65-method invariant), enforced `[0.0, 1.0]` battery & non-negative distance (`67 / 67` tests, `ruff`, `mypy --platform linux`, `check_docs` pass) |
| 8 | 2026-12-24 | `sruja-ai/sruja` | [PR #728](https://github.com/sruja-ai/sruja/pull/728) (Fixes #702) | Bug + Tests | **Merged** | Merged 2026-12-25; gated empty-diagram freshness & `missing-owner` checks in `src/io/maintenance.ts` while keeping expiring links & drawn sibling diagrams (`29 / 29` targeted tests, `oxlint`, `tsc -b`, `vite build` pass) |
| 9 | 2026-12-25 | `namasteadi/PAM` | [PR #46](https://github.com/namasteadi/PAM/pull/46) (Fixes #24) | Tests + CI | **Merged** | Merged 2026-12-25; `@namasteadi` praised clear zero-dep tests & confirming `/bank/` & `/health/` blocks (`11 / 11` tests pass) |
| 10 | 2026-12-25 | `adam-atomic-git/design-system-atomic` | [PR #36](https://github.com/adam-atomic-git/design-system-atomic/pull/36) (Fixes #33) | Bug + Tests | Open | Added `stripJsComments` in `audit.mjs` to ignore `//`, `/* */`, and `{/* */}` comments; addressed `@adam-atomic-git` review (ignore `://` URLs, limit `{/* */}` to `.md`/`.mdx`; `10 / 10` tests pass) |
| 11 | 2026-12-25 | `adam-atomic-git/ui-ux-design-atomic` | [PR #9](https://github.com/adam-atomic-git/ui-ux-design-atomic/pull/9) (Fixes #6) | Bug + Tests | **Merged** | Merged 2026-12-25; added brace/quote-aware `openTags` helper in `check.mjs` so `click-on-div`, `img-no-size`, and `img-no-alt` don't stop at `=>` in JSX props (`run.sh` 100% pass) |
| 12 | 2026-12-25 | `atiqpro63/tidyforge` | [PR #23](https://github.com/atiqpro63/tidyforge/pull/23) (Fixes #18) | Feature + Tests | Open | Added `--null-tokens` CLI flag on `inspect`/`clean` and threaded extra null placeholders through `auditor.py`, `clean_dataframe`, and generated `cleaning_pipeline.py` (`9 / 9` pytest + `ruff` pass) |
| 13 | 2026-12-25 | `valtoryn/warehouse-robotics` | [PR #374](https://github.com/valtoryn/warehouse-robotics/pull/374) (Fixes #368) | Bug + Tests | **Merged** | Merged 2026-12-26 by `@bhogesararam23` with all 5 CI jobs + Greptile green |
| 14 | 2026-12-25 | `namasteadi/PAM` | [PR #48](https://github.com/namasteadi/PAM/pull/48) (Fixes #37) | Tests | **Merged** | Merged 2026-12-25; `@namasteadi` praised covering all 6 targets with no DB/model required (`10 / 10` pass offline) |
| 15 | 2026-12-25 | `namasteadi/PAM` | [PR #49](https://github.com/namasteadi/PAM/pull/49) | Bug + Tests | **Merged** | Merged 2026-12-25; `@namasteadi` praised splitting the case-insensitive trailer regex fix into its own PR with a test |
| 16 | 2026-12-25 | `bitilia/es3d` | [PR #19](https://github.com/bitilia/es3d/pull/19) (Fixes #15) | Bug + Tests | **Merged** | Merged 2026-12-25; stripped `.gz` / mapped `.svgz`→`.svg` after CLI gunzip in `scripts/es3d-cli.mjs` so gzipped OpenSCAD imports detect `.scad` (`18 / 18` tests pass; CodeFactor green) |
| 17 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #52](https://github.com/lucifer-135/link-necromancer-cli/pull/52) (Fixes #46) | Bug + Tests | **Merged** | Merged 2026-12-25 (13 min after opening!); validated RFC 3986 URI scheme in `parseCheck` (`packages/cli/src/args.ts`), suggesting `https://<input>` while keeping `ftp://` & `mailto:` skipped (`69 / 69` tests, `tsc --build`, `eslint` pass) |
| 18 | 2026-12-25 | `wubeZ/dontrun` | [PR #47](https://github.com/wubeZ/dontrun/pull/47) (Fixes #42) | Bug + Tests | **Merged** | Merged 2026-12-25; switched to `(?<![\w.])socket\b` in `SUSPICIOUS` & `PY_SUSPICIOUS`, added socket + Perl hook tests, ran live `psf/requests` scan (`ruff`, `pyright`, `pytest` pass) |
| 19 | 2026-12-25 | `Gabrielbprado/ordo` | [PR #86](https://github.com/Gabrielbprado/ordo/pull/86) (Fixes #84) | Bug + Tests | **Merged** | Merged 2026-12-25; `@Gabrielbprado` verified atomic `ordo export` at every failure step on Linux and praised the two fast review rounds |
| 20 | 2026-12-25 | `wubeZ/dontrun` | [PR #48](https://github.com/wubeZ/dontrun/pull/48) (Fixes #45) | Bug + Tests | **Merged** | Merged 2026-12-25; skipped `"Also scanned 1 branches and tags..."` footer in `src/dontrun/report.py` when `len(refs_scanned) <= 1` |
| 21 | 2026-12-25 | `atiqpro63/tidyforge` | [PR #28](https://github.com/atiqpro63/tidyforge/pull/28) (Fixes #19) | Bug + Tests | Open | Added empty/header-only CSV, colliding header (`col`/`col_2`), and in-memory `.xlsx` tests; fixed real pandas 3 `int('')` crash on empty string-typed columns in `src/tidyforge/auditor.py` (`11 / 11` pytest + `ruff` pass) |
| 22 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #53](https://github.com/lucifer-135/link-necromancer-cli/pull/53) (Fixes #48) | Bug + Tests | **Merged** | Merged 2026-12-26; atomic writes in `necro fix` (`writeFileAtomic` + `access(W_OK)` read-only guard per `@lucifer-135` review + `0o444` & hard-link tests) |
| 23 | 2026-12-25 | `study8677/amux` | [PR #17](https://github.com/study8677/amux/pull/17) (Fixes #16) | Bug + Tests | Open | Newline boundary guard in `appendLines` (`src/core/jsonl.ts`); addressed `@study8677` review to ignore only `ENOENT` and rethrow `EACCES` + added mocked `EACCES` tests (`7 / 7` tests + `typecheck` pass) |
| 24 | 2026-12-25 | `bitilia/es3d` | [PR #20](https://github.com/bitilia/es3d/pull/20) (Fixes #16) | Bug + Tests | **Merged** | Merged 2026-12-25; added folder-confined `scadCompanions` (`include`, `use`, STL `import()`, nested includes) in `scripts/es3d-cli.mjs` |
| 25 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #54](https://github.com/lucifer-135/link-necromancer-cli/pull/54) (Fixes #42) | Bug + Tests | **Merged** | Merged 2026-12-26; split never-requested `skipped` links (without `httpStatus`) into **Not checked** in `packages/action/src/render/pr-comment.ts`, rebuilt `packages/action/dist/index.mjs` |
| 26 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #76](https://github.com/lucifer-135/link-necromancer-cli/pull/76) (Fixes #44) | Feature + Tests | **Merged** | Merged 2026-12-26; extracted `author.url`, `contributors[].url`, and `maintainers[].url` object entries in `packages/core/src/extract/package-json.ts` + rebuilt `packages/action/dist/index.mjs` |
| 27 | 2026-12-25 | `study8677/Steward` | [PR #12](https://github.com/study8677/Steward/pull/12) (Fixes #11) | Bug + Tests | Open | Guarded dashboard `event-input` `keydown` against active IME composition (`event.isComposing \|\| event.keyCode === 229`) and added `tests/dashboard-keyboard.test.js` (`5 / 5` `node --test` pass) |
| 28 | 2026-12-25 | `namasteadi/PAM` | [PR #50](https://github.com/namasteadi/PAM/pull/50) (Fixes #22) | Bug + Tests | **Merged** | Merged 2026-12-25; `@namasteadi` praised re-queueing until the dedup window passes and skipping unchanged text even after a restart (`3 / 3` offline tests pass) |
| 29 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #78](https://github.com/lucifer-135/link-necromancer-cli/pull/78) (Fixes #49) | Tests | **Merged** | Merged 2026-12-26; added `afterEach` cleanup of `.necromancer` in `packages/cli/tests/integration/cli.test.ts` so hostile-repo integration tests pass in any order |
| 30 | 2026-12-25 | `lucifer-135/link-necromancer-cli` | [PR #79](https://github.com/lucifer-135/link-necromancer-cli/pull/79) (Fixes #33) | Feature + Tests | **Merged** | Merged 2026-12-26; added `--format pretty\|json` to `necro check` (`args.ts`, `commands/check.ts`, `README.md`) reusing core `formatReport` |
| 31 | 2026-12-26 | `bitilia/es3d` | [PR #74](https://github.com/bitilia/es3d/pull/74) (Fixes #71) | Bug + Tests | **Merged** | Merged 2026-12-26; preserved comments before and after root in CLI `expand` |
| 32 | 2026-12-26 | `bitilia/es3d` | [PR #75](https://github.com/bitilia/es3d/pull/75) (Fixes #72) | Bug + Tests | **Merged** | Merged 2026-12-26; preserved JSON ES3D syntax after Studio Build edits |
| 33 | 2026-12-26 | `bitilia/es3d` | [PR #76](https://github.com/bitilia/es3d/pull/76) (Fixes #69) | Feature + Tests | **Merged** | Merged 2026-12-26; added JSON ES3D output format to converter |
| 34 | 2026-12-26 | `bitilia/es3d` | [PR #77](https://github.com/bitilia/es3d/pull/77) (Fixes #68) | Feature + Tests | **Merged** | Merged 2026-12-26; added STL export option to Studio Save menu |
| 35 | 2026-12-26 | `Gabrielbprado/ordo` | [PR #132](https://github.com/Gabrielbprado/ordo/pull/132) (Fixes #22) | Bug + Tests | **Merged** | Merged 2026-12-26; previewed final collision/duplicate destination names in `ordo run --dry-run` |
| 36 | 2026-12-26 | `Gabrielbprado/ordo` | [PR #133](https://github.com/Gabrielbprado/ordo/pull/133) (Fixes #67) | Docs | **Merged** | Merged 2026-12-26; clarified that auto mode moves files rejected in assisted mode |
| 37 | 2026-12-26 | `danielfullsite/memora-checks` | [PR #123](https://github.com/danielfullsite/memora-checks/pull/123) (Fixes #114) | Bug + Tests | **Merged** | Merged 2026-12-26; honored `--output` with `--against` across text, CSV, and JSON in JS CLI |
| 38 | 2026-12-26 | `valtoryn/warehouse-robotics` | [PR #419](https://github.com/valtoryn/warehouse-robotics/pull/419) (Fixes #407) | Bug + Tests | **Merged** | Merged 2026-12-26; refused unknown or non-text customer order priority |
| 39 | 2026-12-26 | `valtoryn/warehouse-robotics` | [PR #421](https://github.com/valtoryn/warehouse-robotics/pull/421) (Fixes #409) | Bug + Tests | **Merged** | Merged 2026-12-26; refused contradictory inventory limits, non-positive weights, and duplicate barcodes |
| 40 | 2026-12-26 | `lucifer-135/link-necromancer-cli` | [PR #209](https://github.com/lucifer-135/link-necromancer-cli/pull/209) (Fixes #98) | Feature + Tests | **Merged** | Merged 2026-12-26; scanned GitHub Actions workflow files in web app |
| 41 | 2026-12-26 | `lucifer-135/link-necromancer-cli` | [PR #208](https://github.com/lucifer-135/link-necromancer-cli/pull/208) (Fixes #58) | Feature + Tests | Open | Added Draft-07 JSON Schema for `necromancer.config.json`; addressed `@lucifer-135` review (`http://json-schema.org/draft-07/schema#` + `docs/structure.md`) |
| 42 | 2026-12-26 | `valtoryn/warehouse-robotics` | [PR #422](https://github.com/valtoryn/warehouse-robotics/pull/422) (Fixes #410) | Bug + Tests | Open | Maintenance lifecycle state + pause preservation; addressed `@bhogesararam23` review (`remove_robot` + active-fault assertion + regression test) |
| 43 | 2026-12-26 | `sujay2306/mcp-orbit` | [PR #45](https://github.com/sujay2306/mcp-orbit/pull/45) (Fixes #32) | Feature + Tests | Open | Set all four MCP tool hints on discovery tools |
| 44 | 2026-12-26 | `sujay2306/mcp-orbit` | [PR #47](https://github.com/sujay2306/mcp-orbit/pull/47) (Fixes #33) | Feature + Tests | Open | Added Zed MCP server discovery in `orbit import` |
| 45 | 2026-12-26 | `sujay2306/mcp-orbit` | [PR #48](https://github.com/sujay2306/mcp-orbit/pull/48) (Fixes #34) | Feature + Tests | Open | Added Cline & Roo Code MCP server discovery in `orbit import` |
| 46 | 2026-12-26 | `sujay2306/mcp-orbit` | [PR #51](https://github.com/sujay2306/mcp-orbit/pull/51) (Fixes #35) | Feature + Tests | Open | Configurable activity log size via `--log-keep` and `ORBIT_LOG_KEEP` |
| 47 | 2026-12-26 | `sujay2306/mcp-orbit` | [PR #54](https://github.com/sujay2306/mcp-orbit/pull/54) (Fixes #36) | Feature + Tests | Open | Added `--json` output for `list` and `search` |
| 48 | 2026-12-26 | `Dilli-Raj-Timalsina/AdminX` | [PR #146](https://github.com/Dilli-Raj-Timalsina/AdminX/pull/146) (Fixes #126) | Bug + Tests | Open | Rejected NUL characters in text, JSON, search, and filters with 400 |
| 49 | 2026-12-26 | `Dilli-Raj-Timalsina/AdminX` | [PR #148](https://github.com/Dilli-Raj-Timalsina/AdminX/pull/148) (Fixes #129) | Bug + Tests | Open | Added error state and retry on failed list requests in admin UI |
| 50 | 2026-12-26 | `Dilli-Raj-Timalsina/AdminX` | [PR #149](https://github.com/Dilli-Raj-Timalsina/AdminX/pull/149) (Fixes #134) | Feature + Tests | Open | Printed clear actionable CLI messages on server listen errors |
| 51 | 2026-12-26 | `wubeZ/dontrun` | [PR #51](https://github.com/wubeZ/dontrun/pull/51) (Fixes #46) | Bug + Tests | Open | Omitted `"only on <default>"` note for default-branch findings in fetched repos |
| 52 | 2026-12-26 | `danielfullsite/memora-checks` | [PR #124](https://github.com/danielfullsite/memora-checks/pull/124) (Fixes #118) | Feature + Tests | Closed | Closed due to overlap with #121 merged minutes prior |

**Running Total (12-month rolling window):** `33 / 100` merged external PRs (`18` open, `1` closed due to overlap, across `18` distinct TypeScript, JavaScript & Python repos; `52` external PRs total).

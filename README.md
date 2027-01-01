# cronvet

[![npm version](https://img.shields.io/npm/v/@dankomaster/cronvet.svg)](https://www.npmjs.com/package/@dankomaster/cronvet)
[![CI](https://github.com/DankOMaster/cronvet/actions/workflows/ci.yml/badge.svg)](https://github.com/DankOMaster/cronvet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

**Cross-platform cron & scheduled-job toolkit — linter, DST & maintenance-window simulator, dialect converter, collision staggerer, calendar exporter, and test helper.**

Stop shipping silent cron bugs across **Unix crontabs**, **GitHub Actions**, **Vercel**, **Cloudflare Workers**, **Kubernetes `CronJob`**, **GitLab CI**, **Render**, **PostgreSQL / Supabase `pg_cron`**, **Netlify Scheduled Functions**, **AWS EventBridge**, **Serverless Framework**, **HashiCorp Nomad**, **Terraform**, **Celery Beat**, **Go (robfig/cron)**, **Java/Kotlin Spring**, **systemd timers**, and **Node.js (`node-cron` / `Croner`)**. `cronvet` scans your repository with **zero runtime dependencies** and catches:

- **Malformed syntax & Quartz-only tokens** (`CV001`)
- **Impossible calendar dates** like Feb 30 or Apr 31 (`CV002`)
- **POSIX day-of-month + day-of-week OR-logic traps** (`0 9 13 * 5` runs every 13th *OR* every Friday!) (`CV003`)
- **Daylight Saving Time (DST) skips, fall-back double-runs & UTC-to-local drift** across any IANA timezone (`CV004`)
- **Platform-specific traps** like 6-field cron, unsupported `@daily` aliases, GitHub Actions' 5-minute minimum interval, and K8s missing `spec.timeZone` (`CV005`)
- **Midnight "thundering herd" collisions** where multiple jobs fire at the exact same minute (`CV006`)
- **Duplicate schedules** declared twice in the same file/target (`CV007`)
- **Uneven `*/N` step intervals** like `*/45` or `*/7` that silently reset at `:00` / `00:00` (`CV008`)
- **Wildcard-minute traps** like `* 9 * * *` (fires 60 times between 09:00–09:59 instead of once!) & every-minute runs (`CV009`)

---

## Quickstart

### 1. Scan your repository

```bash
npx @dankomaster/cronvet check .
```

Audit local-time DST drift against your team's timezone:

```bash
npx @dankomaster/cronvet check . --tz America/New_York
```

Emit native inline GitHub Actions PR annotations or control the CI failure threshold:

```bash
npx @dankomaster/cronvet check . --format github
npx @dankomaster/cronvet check . --fail-on warning   # error (default), warning, info, or none
```

Bootstrap a `.cronvetrc.json` config file by scanning your repository, or inventory every scheduled job across platforms:

```bash
npx @dankomaster/cronvet init . --tz America/New_York
npx @dankomaster/cronvet list . --tz America/New_York --format markdown
```

### 2. Generate an interactive visual timeline & DST HTML report

```bash
npx @dankomaster/cronvet report . --tz America/New_York --out cronvet-report.html
```

Produces a self-contained, offline HTML dashboard with a 24-hour firing timeline, thundering-herd collision density bars, platform filters, DST transition windows, and diagnostics ledger (light & dark themes).

### 3. Check maintenance windows, stagger collisions, convert dialects & export calendars

Find every job across your entire repo that fires during a planned database or deploy maintenance window:

```bash
npx @dankomaster/cronvet window . --from 2026-03-08T01:00Z --to 2026-03-08T05:00Z --tz America/New_York
```

Automatically compute non-colliding, DST-safe staggered schedules for midnight thundering herds (preview or apply in-place):

```bash
npx @dankomaster/cronvet stagger . --tz America/New_York
npx @dankomaster/cronvet stagger . --tz America/New_York --apply
```

Translate cron expressions safely between platforms (`posix`, `github-actions`, `aws-eventbridge`, `quartz`, `celery-beat`, `nomad`):

```bash
npx @dankomaster/cronvet convert "0 9 * * 1-5" --to aws-eventbridge
npx @dankomaster/cronvet convert "cron(15 4 ? * 2-6 *)" --to celery-beat
```

Export all repo schedules into an `.ics` calendar (Google Calendar / Outlook), `.csv`, or a 24-hour Mermaid Gantt chart:

```bash
npx @dankomaster/cronvet export . --format ics --days 14 --out schedules.ics
npx @dankomaster/cronvet export . --format mermaid --tz America/New_York
```

CSV and calendar exports include up to 200 events per job. If any runs are missing because of this limit, the CLI warns on stderr. Split the export into shorter ranges for frequent jobs.

Diff scheduled jobs across git branches/commits (including monthly run-count deltas & newly introduced diagnostics) or audit total execution volume:

```bash
npx @dankomaster/cronvet diff main --format markdown
npx @dankomaster/cronvet budget . --tz America/New_York
```

Run `cronvet` as a **zero-dependency stdio MCP server** so AI coding agents can call `cronvet_check`, `cronvet_explain`, `cronvet_convert`, `cronvet_window`, `cronvet_stagger`, `cronvet_budget`, and `cronvet_diff`:

```bash
npx @dankomaster/cronvet mcp
```

### 4. Explain any cron expression & preview upcoming runs

```bash
npx @dankomaster/cronvet explain "30 2 * * *" --tz America/New_York --year 2026
npx @dankomaster/cronvet next "0 9 * * 1-5" --tz Europe/London --count 5
```

### 5. Assert cron invariants in Vitest / Jest / `node:test`

```bash
npm install --save-dev @dankomaster/cronvet
```

```ts
import { expectCron } from '@dankomaster/cronvet';

expectCron('15 6 * * 1-5')
  .toBeValid()
  .toAvoidDomDowOrTrap()
  .toBeDstSafe('America/New_York', 2026)
  .toHaveMinInterval(60)
  .toFireAtLeast(20, { inDays: 30 });
```

---

## Supported Platforms

| Platform | Files Detected | Timezone Behavior |
| :--- | :--- | :--- |
| **GitHub Actions** | `.github/workflows/*.yml`, `*.yaml` | Strict UTC, 5-field POSIX, 5-min minimum |
| **Vercel** | `vercel.json` (`crons[].schedule`) | Strict UTC, 5-field POSIX |
| **Cloudflare Workers** | `wrangler.toml`, `wrangler.json`, `wrangler.jsonc` | Strict UTC, 5-field POSIX |
| **Kubernetes `CronJob`** | `**/*.yml`, `**/*.yaml` (`kind: CronJob`) | Reads explicit `spec.timeZone` (flags DST skips/double-runs!) |
| **GitLab CI** | `.gitlab-ci.yml`, `.gitlab/schedules.yml` | Reads `cron:` & optional `cron_timezone:` |
| **Unix crontab** | `crontab`, `*.cron`, `cron.d/*` | 5-field schedules and aliases such as `@daily`. `CRON_TZ` and `TZ` apply to subsequent jobs. |
| **Render** | `render.yaml`, `render.yml` (`type: cron`) | Strict UTC, 5-field POSIX |
| **PostgreSQL / Supabase `pg_cron`** | `**/*.sql` (`cron.schedule(...)`, `cron.schedule_in_database(...)`) | Server timezone (defaults to UTC), 5-field POSIX |
| **Netlify Scheduled Functions** | `netlify.toml` (`[functions."<name>"]` `schedule = "..."`) | Strict UTC, 5-field POSIX + `@hourly`/`@daily`/`@weekly`/`@monthly`/`@yearly` |
| **Serverless Framework** | `serverless.yml`, `serverless.yaml` | UTC. Reads literal AWS `cron(...)` schedules in function events, either directly or under `schedule.rate`. |
| **AWS EventBridge** | `template.yaml`, `template.yml` | SAM `Schedule` and EventBridge rules use UTC. SAM `ScheduleV2` and Scheduler schedules honor `ScheduleExpressionTimezone`. |
| **Celery Beat** | `**/*.py` | Literal `crontab(...)` keyword arguments and same-file `app.conf.timezone` (defaults to UTC). |
| **Node.js cron** | `*.js`, `*.ts`, `*.mjs`, `*.mts` (`cron.schedule(...)`, `new Cron(...)`), excluding tests | Reads an explicit literal `timezone`; otherwise use audit timezone for the process-local schedule. |
| **Java/Kotlin Spring** | `*.java`, `*.kt` (`@Scheduled(cron = "...")`), excluding test directories | Literal IANA `zone` or audit timezone for the scheduler-local schedule. |
| **Go robfig/cron** | `*.go` (`receiver.AddFunc(...)`, `receiver.AddJob(...)`), excluding `*_test.go` | Reads literal `CRON_TZ=` / `TZ=` prefixes; otherwise uses the audit timezone. |
| **HashiCorp Nomad** | `*.nomad`, `*.nomad.hcl` | Reads literal `periodic.cron` / `periodic.crons` and optional `time_zone` (defaults to UTC). |
| **systemd timers** | `*.timer` (`[Timer]` → `OnCalendar=`) | Literal UTC or IANA timezone with a slash; otherwise use audit timezone for the host-local schedule. |
| **Terraform** | `*.tf` (`google_cloud_scheduler_job`, `aws_cloudwatch_event_rule`) | Google Cloud Scheduler uses 5-field POSIX cron and honors literal `time_zone` (defaults to UTC); CloudWatch rules run in UTC. |

For EventBridge, use literal `cron(...)` values in block-style YAML. For example, `cron(30 2 * * ? *)` becomes `30 2 * * *` for analysis. Numeric weekdays shift from 1–7 to 0–6. The extractor skips restricted years, `rate(...)`, `at(...)`, and computed expressions. The POSIX parser does not support AWS extensions such as `L`, `W`, or `#`.

Nomad extraction supports literal schedules in job-level `periodic` blocks. Computed HCL expressions (including interpolations and computed time zones) are not evaluated. An omitted or empty `time_zone` defaults to UTC. Periodic blocks with a nonempty explicit timezone not recognized by the simulator are skipped rather than assuming UTC. Nomad uses a [cronexpr](https://github.com/hashicorp/cronexpr#other-details) dialect: six fields include a trailing year, not leading seconds. For analysis, unrestricted year (`*`) and an explicit zero second in seven-field schedules are removed; restricted years, nonzero/variable seconds, and extended date selectors (`L`, `W`, `#`, `?`) are skipped. Extraction inventories configured schedules, including disabled periodic blocks. The minute-resolution report analyzes each `crons` entry separately; it does not deduplicate overlapping expressions into the single runtime launch Nomad would make.

For Terraform, the extractor only reads directly assigned quoted schedules and time zones; computed values, templates, heredocs and unknown time zones are skipped. CloudWatch cron expressions are normalized using the same rules as EventBridge. Cron aliases and Google Cloud Scheduler’s alternative groc formats are not supported. The `.terraform` module/provider cache is skipped during directory scanning.

Celery Beat extraction recognizes bare `crontab(...)` and `celery.schedules.crontab(...)` calls with literal decimal integer or string keyword arguments, defaulting omitted fields to `*`. Named weekdays/months are normalized to numbers (Sunday = 0); wrapping ranges are expanded to equivalent lists. Since Celery requires both day-of-month and day-of-week matches while POSIX cron uses OR when both are restricted, schedules with both restrictive fields are skipped rather than misrepresented. A literal same-file `app.conf.timezone` assignment supplies the explicit zone; invalid, dynamic, or conflicting assignments are skipped. Without one, stock Celery's UTC default is assumed. This is static inventory, not Python execution or import/name/control-flow resolution: aliases, positional arguments, iterable values, computed arguments, other timezone configuration mechanisms, and custom scheduling behavior are not evaluated. Task identities are not resolved, so CV007 does not assume equal anonymous Celery schedules in the same file are duplicates; CV006 still reports coincident schedules.

Node.js extraction recognizes the literal call spellings shown above without resolving imports or arbitrary expressions. It reads single- and double-quoted schedules and direct literal `timezone` options, not templates, escaped strings, spread/computed option objects, or dialect-changing Croner options. The minute-resolution analyzer supports ordinary five-field expressions and six-field expressions with an explicit zero second; it skips known incompatible selectors, year fields, one-shot dates, nonzero/variable seconds, and node-cron patterns with both day fields restricted (node-cron uses AND, not POSIX OR). Node test-runner filename conventions (such as `test-billing.js`, `billing-test.js`, and `billing_test.mjs`) are excluded. CV004 identifies wall-clock gaps and overlaps; real runtime handling differs by library and version. CV006 uses the same explicit or audit timezone as the schedule inventory; CV007 is not emitted for unresolved callback identities.

Spring extraction recognizes bare or fully qualified `@Scheduled` annotations in Java/Kotlin source without evaluating imports, property placeholders, expressions, configuration, method identities or runtime schedules. Simple double-quoted strings and literal Kotlin raw strings are supported; escaped strings and Java text blocks are skipped. Java files containing raw Unicode escapes are skipped rather than guessing preprocessed token/comment boundaries. It normalizes six-field schedules with literal zero seconds and Spring aliases to minute-resolution analysis. Month and weekday names become numbers; weekdays are enumerated using Spring's 0/7 Sunday and java.time step semantics. Equal Sunday ranges written with `SUN` or `7` at both endpoints (including stepped forms) are skipped: Spring releases and newer upstream differ in how they interpret those ranges, and the extractor does not resolve Spring versions. Both restricted day-of-month and day-of-week selectors cannot be represented faithfully (Spring uses AND, POSIX OR) and are skipped, as are nonzero/variable seconds, internal non-space field separators, `?`, `L`, `W`, `#`, invalid expressions, nonliteral/unknown timezones, offset-only or non-exact-case zone identifiers, and test directories (`test`, `tests`, `integrationTest`, `androidTest`, `testFixtures`, `unitTest`). Other trigger types are not modeled. Explicit zones must use an exact-case IANA identifier recognized by the simulator (including selected familiar aliases and named Etc/GMT offsets); arbitrary aliases/custom offsets are not resolved. Use the audit timezone when zone is omitted or empty. CV004 identifies wall-clock gaps/overlaps without promising runtime behavior. CV007 skips unresolved method identities, CV006 still detects coincidences, and stagger requires manual edits to Spring annotations.

Go extraction recognizes method calls with a literal first string argument (double-quoted or raw backtick) without resolving imports, receiver types, configuration or control flow. It inventories the default robfig/cron v3 five-field calendar syntax and named schedule aliases; weekday/month names and wildcard forms are normalized for analysis. `@every` durations, computed arguments, custom parser/seconds configurations, invalid expressions and unrecognized timezones are not modeled. Use the audit timezone for the scheduler location when no explicit prefix is present (including `Local`). CV007 skips unresolved task identities; CV006 still reports coincident schedules. Stagger suggestions require manual Go code edits.

systemd timer extraction follows [systemd.time(7)](https://www.freedesktop.org/software/systemd/man/latest/systemd.time.html) for a conservative minute-resolution subset. It maps `minutely`, `hourly`, `daily`, `weekly` (Monday), `monthly`, `yearly`/`annually`, `quarterly` and `semiannually`, optional named weekdays, unrestricted years, date/time components with literal numbers, lists, ascending `..` ranges and numeric repetitions (e.g. `*:2/15`). Omitted dates/times default to every day/midnight; omitted seconds are zero. UTC and valid IANA names with a slash are honored; host-local calendars use the audit timezone (UTC if unspecified). Restricted years, nonzero or variable/fractional seconds, end-of-month selectors (`~`), unsupported timezones and simultaneous restricted day-of-month/weekday (systemd AND versus POSIX OR) are skipped. Monotonic timer directives are not schedules in cronvet; empty timer assignments reset preceding expressions. Nonzero or unknown randomized delay/offset settings skip the unit. Unit syntax supports comment-only lines and backslash continuations. The inventory is of standalone unit files, not merged drop-ins or actual activations: multiple expressions are inventoried separately (CV006 groups entries in one unit as one target, but window/budget counts are nominal declaration counts); accuracy/coalescing, clock changes, persistence, service state and runtime DST handling are not simulated. Stagger changes to `OnCalendar=` must be made manually.

Want to add Fly.io? See [CONTRIBUTING.md](./CONTRIBUTING.md) — every extractor is a single self-contained file!

---

## Built-in Lint Rules

| Rule ID | Name | Default Severity | What It Catches |
| :--- | :--- | :---: | :--- |
| `CV001` | `invalid-syntax` | `error` | Malformed expressions, out-of-range numbers, Quartz-only tokens (`?`, `L`, `W`, `#`) |
| `CV002` | `impossible-date` | `error` / `info` | Nonexistent dates (Feb 30, Apr 31) and leap-day-only notices (Feb 29) |
| `CV003` | `dom-dow-or-trap` | `warning` | Restricting both day-of-month and day-of-week (POSIX evaluates them with `OR`, not `AND`) |
| `CV004` | `dst-transition` | `warning` / `info` | Exact DST spring-forward skips, fall-back double-runs, and UTC-to-local wall-clock drift |
| `CV005` | `platform-limits` | `error` / `warning` / `info` | 6-field cron, unsupported `@aliases`, GitHub Actions `< 5m` interval & `:00` advisory, K8s missing `spec.timeZone` |
| `CV006` | `thundering-herd` | `warning` | Multiple scheduled jobs across the repo colliding at the exact same minute |
| `CV007` | `duplicate-schedule` | `warning` | Exact duplicate normalized cron schedule declared twice in the same file/target |
| `CV008` | `uneven-step` | `warning` | Non-divisor `*/N` steps in minute (`60 % N !== 0`) or hour (`24 % N !== 0`) that silently reset at `:00` / `00:00` |
| `CV009` | `wildcard-minute-trap` | `warning` / `info` | Wildcard minute `*` paired with a specific hour (e.g. `* 9 * * *` fires 60 times!) and every-minute (`* * * * *`) schedules |

---

## Configuration File (`.cronvetrc.json`)

Drop an optional `.cronvetrc.json` (or `cronvet.config.json`) in your repository root so every developer and CI run shares defaults:

```json
{
  "timeZone": "America/New_York",
  "strict": false,
  "ignoreRules": ["CV005"],
  "exclude": ["examples/**", "fixtures/**"]
}
```

CLI flags (`--tz`, `--year`, `--strict`, `--fail-on`, `--ignore`) always override config file settings. Run `npx @dankomaster/cronvet init` to generate a starter `.cronvetrc.json` (pass `--force` to overwrite an existing file). You can also render a GitHub Job Summary Markdown table via `npx @dankomaster/cronvet check . --format markdown` or a SARIF 2.1.0 report for GitHub Code Scanning via `npx @dankomaster/cronvet check . --format sarif`.

### Inline Suppressions (`cronvet-ignore`)

Suppress a single intentional schedule inline (on the same line or immediately above it) without disabling the rule repo-wide:

```yaml
on:
  schedule:
    # cronvet-ignore CV005 -- intentional top-of-hour billing batch
    - cron: '0 0 * * *'
```

Supports `#` (YAML/TOML), `//` (JSONC), `--` (SQL `pg_cron`), and `/* ... */` comments. Omit rule IDs (`# cronvet-ignore`) to suppress all rules for that schedule.

---

## Reusable GitHub Action

Drop `cronvet` into any repository workflow with [`action.yml`](./action.yml):

```yaml
name: Lint Cron Schedules
on: [pull_request]

jobs:
  cronvet:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: DankOMaster/cronvet@v0
        with:
          tz: America/New_York
          strict: 'false'
          report-path: cronvet-report.html
```

---

## License

[MIT](./LICENSE) © 2026 DankOMaster

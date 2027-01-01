#!/usr/bin/env node

import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeWindow,
  applyStaggerPlan,
  calculateScheduleBudget,
  checkProject,
  convertCron,
  diffGitSchedules,
  explainCron,
  exportSchedules,
  findDstIssues,
  formatSarif,
  formatZonedDate,
  generateHtmlReport,
  getNextRuns,
  isValidTimeZone,
  loadProjectConfig,
  parseCron,
  parseWindowTimestamp,
  scanDirectory,
  startMcpServer,
  suggestStaggeredSchedules,
  VALID_CONVERT_TARGETS,
  VALID_EXPORT_FORMATS,
} from './index.js';
import type {
  ConvertTarget,
  CronvetConfig,
  ExportFormat,
  ScheduleBudgetResult,
  ScheduleDiffResult,
  StaggerPlan,
  WindowAnalysisResult,
} from './index.js';
import type { CheckResult, LintDiagnostic } from './types.js';

type FailOnLevel = 'error' | 'warning' | 'info' | 'none';
const VALID_FAIL_ON = new Set<FailOnLevel>(['error', 'warning', 'info', 'none']);

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { version: string };

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  const booleanFlags = new Set(['strict', 'force', 'apply', 'help', 'h', 'version', 'v', 'no-color']);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        flags[key] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (!booleanFlags.has(key) && next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      const key = arg.slice(1);
      flags[key] = true;
    } else {
      positionals.push(arg);
    }
  }

  const command = positionals[0] ?? 'help';
  return { command, positionals: positionals.slice(1), flags };
}

function escapeGitHubAnnotation(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function formatGitHubActions(diagnostics: LintDiagnostic[]): string {
  return diagnostics
    .map((d) => {
      const level = d.severity === 'info' ? 'notice' : d.severity;
      const msg = escapeGitHubAnnotation(`[${d.ruleId}] ${d.message}`);
      return `::${level} file=${d.file},line=${d.line}::${msg}`;
    })
    .join('\n');
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatMarkdown(result: CheckResult): string {
  const lines: string[] = [];
  lines.push('## cronvet Schedule Audit');
  lines.push('');
  lines.push(
    `- **Files scanned:** ${result.filesScanned} · **Schedules:** ${result.jobs.length} · **Errors:** ${result.errorCount} · **Warnings:** ${result.warningCount} · **Info:** ${result.infoCount}`,
  );
  lines.push('');

  if (result.diagnostics.length === 0) {
    lines.push('No cron issues found.');
    return lines.join('\n');
  }

  lines.push('| Severity | Rule | Location | Expression | Message |');
  lines.push('| :--- | :--- | :--- | :--- | :--- |');

  for (const d of result.diagnostics) {
    const sev = d.severity.toUpperCase();
    const loc = `\`${escapeMarkdownCell(`${d.file}:${d.line}`)}\``;
    const expr = `\`${escapeMarkdownCell(d.expression)}\``;
    const msg = d.hint
      ? `${escapeMarkdownCell(d.message)} *(Hint: ${escapeMarkdownCell(d.hint)})*`
      : escapeMarkdownCell(d.message);
    lines.push(`| **${sev}** | \`${d.ruleId}\` | ${loc} | ${expr} | ${msg} |`);
  }

  return lines.join('\n');
}

export function formatPretty(result: CheckResult, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;

  const lines: string[] = [];
  lines.push(
    `cronvet scanned ${result.filesScanned} file(s), found ${result.jobs.length} schedule(s).`,
  );

  if (result.diagnostics.length === 0) {
    lines.push(c('32', '✓ No cron issues found.'));
    return lines.join('\n');
  }

  lines.push('');

  for (const d of result.diagnostics) {
    const badge =
      d.severity === 'error'
        ? c('31', 'ERROR')
        : d.severity === 'warning'
          ? c('33', 'WARN ')
          : c('36', 'INFO ');

    const loc = c('1', `${d.file}:${d.line}`);
    const meta = d.jobName ? ` (${d.platform} · ${d.jobName})` : ` (${d.platform})`;
    lines.push(`${badge} [${d.ruleId}] ${loc}${c('90', meta)}`);
    lines.push(`      ${d.message}`);
    if (d.hint) {
      lines.push(`      ${c('90', `Hint: ${d.hint}`)}`);
    }
    lines.push('');
  }

  lines.push(
    `Summary: ${result.errorCount} error(s), ${result.warningCount} warning(s), ${result.infoCount} info.`,
  );

  return lines.join('\n');
}

export interface ListedSchedule {
  file: string;
  line: number;
  platform: string;
  jobName?: string;
  expression: string;
  timeZone: string;
  meaning: string;
  nextRun: string;
}

export function formatListMarkdown(entries: ListedSchedule[], filesScanned: number): string {
  const lines: string[] = [];
  lines.push('## cronvet Schedule Inventory');
  lines.push('');
  lines.push(`- **Files scanned:** ${filesScanned} · **Schedules:** ${entries.length}`);
  lines.push('');
  if (entries.length === 0) {
    lines.push('No scheduled jobs found.');
    return lines.join('\n');
  }
  lines.push('| Location | Platform | Expression | Timezone | Next Run | Meaning |');
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
  for (const e of entries) {
    const loc = `\`${escapeMarkdownCell(`${e.file}:${e.line}`)}\``;
    const plat = e.jobName ? `${escapeMarkdownCell(e.platform)} (${escapeMarkdownCell(e.jobName)})` : escapeMarkdownCell(e.platform);
    lines.push(
      `| ${loc} | ${plat} | \`${escapeMarkdownCell(e.expression)}\` | ${escapeMarkdownCell(e.timeZone)} | ${escapeMarkdownCell(e.nextRun)} | ${escapeMarkdownCell(e.meaning)} |`,
    );
  }
  return lines.join('\n');
}

export function formatListPretty(entries: ListedSchedule[], filesScanned: number, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  lines.push(`cronvet scanned ${filesScanned} file(s), found ${entries.length} schedule(s).`);
  if (entries.length === 0) {
    return lines.join('\n');
  }
  lines.push('');
  for (const e of entries) {
    const loc = c('1', `${e.file}:${e.line}`);
    const meta = e.jobName ? ` (${e.platform} · ${e.jobName})` : ` (${e.platform})`;
    lines.push(`${loc}${c('90', meta)}`);
    lines.push(`  Expr   : ${c('36', e.expression)} (${e.timeZone})`);
    lines.push(`  Meaning: ${e.meaning}`);
    lines.push(`  Next   : ${e.nextRun}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function formatWindowMarkdown(result: WindowAnalysisResult): string {
  const lines: string[] = [];
  lines.push('## cronvet Maintenance Window Impact');
  lines.push('');
  lines.push(
    `- **Window (UTC):** \`${result.startUtc}\` → \`${result.endUtc}\` · **Display TZ:** ${result.displayTimeZone} · **Affected jobs:** ${result.affectedJobCount}/${result.totalJobsScanned} · **Total firings:** ${result.totalFirings}${result.truncated ? '+' : ''}`,
  );
  lines.push('');
  if (result.firings.length === 0) {
    lines.push('No scheduled jobs fire during this window.');
    return lines.join('\n');
  }
  lines.push('| Time | Platform | Location | Expression | Meaning |');
  lines.push('| :--- | :--- | :--- | :--- | :--- |');
  for (const f of result.firings) {
    const plat = f.jobName
      ? `${escapeMarkdownCell(f.platform)} (${escapeMarkdownCell(f.jobName)})`
      : escapeMarkdownCell(f.platform);
    const loc = `\`${escapeMarkdownCell(`${f.file}:${f.line}`)}\``;
    lines.push(
      `| ${escapeMarkdownCell(f.displayTime)} | ${plat} | ${loc} | \`${escapeMarkdownCell(f.expression)}\` | ${escapeMarkdownCell(f.meaning)} |`,
    );
  }
  return lines.join('\n');
}

export function formatWindowPretty(result: WindowAnalysisResult, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  lines.push(
    `Window: ${result.startUtc} -> ${result.endUtc} (display TZ: ${result.displayTimeZone})`,
  );
  lines.push(
    `Scanned ${result.totalJobsScanned} schedule(s): ${result.affectedJobCount} job(s) fire (${result.totalFirings}${result.truncated ? '+' : ''} total run(s)).`,
  );
  if (result.firings.length === 0) {
    lines.push(c('32', '✓ Clear window — no scheduled jobs fire during this period.'));
    return lines.join('\n');
  }
  lines.push('');
  for (const f of result.firings) {
    const loc = c('1', `${f.file}:${f.line}`);
    const meta = f.jobName ? ` (${f.platform} · ${f.jobName})` : ` (${f.platform})`;
    lines.push(`  ${c('36', f.displayTime)}  ${loc}${c('90', meta)}  [${f.expression}]`);
  }
  return lines.join('\n');
}

export function formatStaggerMarkdown(plan: StaggerPlan): string {
  const lines: string[] = [];
  lines.push('## cronvet Collision Stagger Plan');
  lines.push('');
  lines.push(
    `- **Collision groups:** ${plan.collisionGroupCount} · **Suggested edits:** ${plan.suggestions.length} · **Manual review:** ${plan.skipped.length}`,
  );
  lines.push('');
  if (plan.suggestions.length === 0 && plan.skipped.length === 0) {
    lines.push('No thundering-herd collisions found.');
    return lines.join('\n');
  }
  if (plan.suggestions.length > 0) {
    lines.push('| Location | Platform | Current | Suggested | Reason |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const s of plan.suggestions) {
      const loc = `\`${escapeMarkdownCell(`${s.file}:${s.line}`)}\``;
      lines.push(
        `| ${loc} | ${escapeMarkdownCell(s.platform)} | \`${escapeMarkdownCell(s.currentExpression)}\` | \`${escapeMarkdownCell(s.suggestedExpression)}\` | ${escapeMarkdownCell(s.reason)} |`,
      );
    }
  }
  return lines.join('\n');
}

export function formatStaggerPretty(plan: StaggerPlan, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  if (plan.collisionGroupCount === 0) {
    lines.push(c('32', '✓ No thundering-herd collisions found. Nothing to stagger.'));
    return lines.join('\n');
  }
  lines.push(
    `Found ${plan.collisionGroupCount} collision group(s): ${plan.suggestions.length} stagger suggestion(s), ${plan.skipped.length} skipped.`,
  );
  lines.push('');
  for (const s of plan.suggestions) {
    const loc = c('1', `${s.file}:${s.line}`);
    lines.push(`${loc} ${c('90', `(${s.platform})`)}`);
    lines.push(`  ${c('33', s.currentExpression)}  ->  ${c('32', s.suggestedExpression)}  (${s.suggestedMeaning})`);
    lines.push(`  ${c('90', s.reason)}`);
    lines.push('');
  }
  for (const sk of plan.skipped) {
    lines.push(`${c('33', 'SKIP')} ${sk.file}:${sk.line} [${sk.expression}] — ${sk.reason}`);
  }
  return lines.join('\n').trimEnd();
}

function formatSignedDelta(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

export function formatDiffMarkdown(diff: ScheduleDiffResult): string {
  const lines: string[] = [];
  lines.push('## cronvet Schedule Diff');
  lines.push('');
  lines.push(
    `- **Comparing:** \`${diff.baseRef}\` → \`${diff.headRef}\` · **Added:** ${diff.added.length} · **Modified:** ${diff.modified.length} · **Removed:** ${diff.removed.length} · **Unchanged:** ${diff.unchangedCount}`,
  );
  lines.push(
    `- **Monthly run budget (30d):** ${diff.totalBaseMonthlyRuns.toLocaleString('en-US')} → ${diff.totalHeadMonthlyRuns.toLocaleString('en-US')} (**${formatSignedDelta(diff.monthlyRunsDelta)}**/mo) · **New issues:** ${diff.newDiagnostics.length} · **Resolved:** ${diff.resolvedDiagnostics.length}`,
  );
  lines.push('');

  if (diff.added.length === 0 && diff.modified.length === 0 && diff.removed.length === 0) {
    lines.push('No schedule changes detected.');
    return lines.join('\n');
  }

  lines.push('| Change | Location | Platform | Schedule | Monthly Runs |');
  lines.push('| :--- | :--- | :--- | :--- | ---: |');
  for (const j of diff.added) {
    lines.push(
      `| **ADDED** | \`${escapeMarkdownCell(`${j.file}:${j.line}`)}\` | ${escapeMarkdownCell(j.platform)} | \`${escapeMarkdownCell(j.expression)}\` | +${j.monthlyRuns} |`,
    );
  }
  for (const j of diff.modified) {
    lines.push(
      `| **MODIFIED** | \`${escapeMarkdownCell(`${j.file}:${j.line}`)}\` | ${escapeMarkdownCell(j.platform)} | \`${escapeMarkdownCell(j.beforeExpression)}\` → \`${escapeMarkdownCell(j.afterExpression)}\` | ${formatSignedDelta(j.monthlyRunsDelta)} |`,
    );
  }
  for (const j of diff.removed) {
    lines.push(
      `| **REMOVED** | \`${escapeMarkdownCell(`${j.file}:${j.line}`)}\` | ${escapeMarkdownCell(j.platform)} | \`${escapeMarkdownCell(j.expression)}\` | -${j.monthlyRuns} |`,
    );
  }

  if (diff.newDiagnostics.length > 0) {
    lines.push('');
    lines.push('### New Diagnostics Introduced');
    for (const d of diff.newDiagnostics) {
      lines.push(`- **${d.severity.toUpperCase()}** \`${d.ruleId}\` \`${d.file}:${d.line}\` — ${d.message}`);
    }
  }
  return lines.join('\n');
}

export function formatDiffPretty(diff: ScheduleDiffResult, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  lines.push(`Schedule diff: ${diff.baseRef} -> ${diff.headRef} (TZ: ${diff.timeZone})`);
  lines.push(
    `Changes: +${diff.added.length} added, ~${diff.modified.length} modified, -${diff.removed.length} removed, ${diff.unchangedCount} unchanged`,
  );
  lines.push(
    `Monthly runs (30d): ${diff.totalBaseMonthlyRuns} -> ${diff.totalHeadMonthlyRuns} (${formatSignedDelta(diff.monthlyRunsDelta)}/mo)`,
  );

  if (diff.added.length > 0 || diff.modified.length > 0 || diff.removed.length > 0) {
    lines.push('');
    for (const j of diff.added) {
      lines.push(`  ${c('32', '+ ADD')} ${j.file}:${j.line} (${j.platform})  ${j.expression}  [+${j.monthlyRuns}/mo]`);
    }
    for (const j of diff.modified) {
      lines.push(
        `  ${c('33', '~ MOD')} ${j.file}:${j.line} (${j.platform})  ${j.beforeExpression} -> ${j.afterExpression}  [${formatSignedDelta(j.monthlyRunsDelta)}/mo]`,
      );
    }
    for (const j of diff.removed) {
      lines.push(`  ${c('31', '- REM')} ${j.file}:${j.line} (${j.platform})  ${j.expression}  [-${j.monthlyRuns}/mo]`);
    }
  }

  if (diff.newDiagnostics.length > 0) {
    lines.push('');
    lines.push(c('31', `New diagnostics introduced (${diff.newDiagnostics.length}):`));
    for (const d of diff.newDiagnostics) {
      lines.push(`  [${d.ruleId}] ${d.file}:${d.line} — ${d.message}`);
    }
  }
  if (diff.resolvedDiagnostics.length > 0) {
    lines.push('');
    lines.push(c('32', `Resolved diagnostics (${diff.resolvedDiagnostics.length}):`));
    for (const d of diff.resolvedDiagnostics) {
      lines.push(`  [${d.ruleId}] ${d.file}:${d.line} — ${d.message}`);
    }
  }
  return lines.join('\n');
}

export function formatBudgetMarkdown(budget: ScheduleBudgetResult): string {
  const lines: string[] = [];
  lines.push('## cronvet Execution Volume Budget');
  lines.push('');
  lines.push(
    `- **Schedules:** ${budget.totalJobs} · **Total / 30d:** ${budget.totalMonthlyRuns.toLocaleString('en-US')} runs · **Est. / Year:** ${budget.totalAnnualRuns.toLocaleString('en-US')} runs`,
  );
  lines.push('');
  if (budget.jobs.length === 0) {
    lines.push('No scheduled jobs found.');
    return lines.join('\n');
  }
  lines.push('| Platform | Location | Expression | Runs / 30d | Est. Runs / Year |');
  lines.push('| :--- | :--- | :--- | ---: | ---: |');
  for (const j of budget.jobs) {
    lines.push(
      `| ${escapeMarkdownCell(j.platform)} | \`${escapeMarkdownCell(`${j.file}:${j.line}`)}\` | \`${escapeMarkdownCell(j.expression)}\` | ${j.monthlyRuns.toLocaleString('en-US')} | ${j.annualRuns.toLocaleString('en-US')} |`,
    );
  }
  return lines.join('\n');
}

export function formatBudgetPretty(budget: ScheduleBudgetResult, useColor: boolean): string {
  const c = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  lines.push(
    `Execution budget across ${budget.totalJobs} schedule(s): ${budget.totalMonthlyRuns.toLocaleString('en-US')} runs/30d (~${budget.totalAnnualRuns.toLocaleString('en-US')}/year)`,
  );
  if (budget.byPlatform.length > 0) {
    lines.push('');
    lines.push(c('1', 'By Platform:'));
    for (const p of budget.byPlatform) {
      lines.push(
        `  ${p.platform.padEnd(20)} ${String(p.jobCount).padStart(3)} job(s)   ${String(p.monthlyRuns).padStart(7)} / 30d   ~${p.annualRuns.toLocaleString('en-US')}/yr`,
      );
    }
  }
  if (budget.jobs.length > 0) {
    lines.push('');
    lines.push(c('1', 'Top Schedules:'));
    for (const j of budget.jobs) {
      lines.push(
        `  ${String(j.monthlyRuns).padStart(6)}/30d  ${c('36', j.expression.padEnd(18))} ${j.file}:${j.line} ${c('90', `(${j.platform})`)}`,
      );
    }
  }
  return lines.join('\n');
}

function getHelpText(): string {
  return `cronvet v${pkg.version} — Cross-platform cron linter, DST simulator & schedule toolkit

Usage:
  cronvet check [dir] [options]       Scan a repo for cron bugs, DST hazards & collisions
  cronvet list [dir] [options]        List all discovered schedules with next run & meaning
  cronvet diff <base> [head] [opts]   Diff schedules across git refs + monthly run delta
  cronvet budget [dir] [options]      Estimate monthly & annual run counts by job & platform
  cronvet window [dir] [options]      List every job firing during a maintenance/ops window
  cronvet stagger [dir] [options]     De-collide thundering-herd schedules (preview or --apply)
  cronvet convert "<expr>" --to <dst> Convert a cron expression between platform dialects
  cronvet export [dir] [options]      Export repo schedules to .ics calendar, .csv, or Mermaid
  cronvet mcp                         Start the zero-dep stdio MCP server for AI agents
  cronvet init [dir] [options]        Create a .cronvetrc.json config in a repository
  cronvet report [dir] [options]      Generate an interactive HTML timeline & DST report
  cronvet explain "<expr>" [options]  Explain a cron expression, next runs & DST impact
  cronvet next "<expr>" [options]     Print upcoming execution timestamps

Options (check):
  --tz <IANA>           Audit DST impact against a timezone (e.g. America/New_York)
  --year <YYYY>         Year to simulate DST transitions (default: current UTC year)
  --format <fmt>        Output format: pretty (default), json, github, markdown, sarif
  --ignore <ids>        Comma-separated rule IDs or names to ignore (e.g. CV005,CV006)
  --strict              Exit with code 1 on warnings as well as errors
  --fail-on <level>     Exit code threshold: error (default), warning, info, or none

Options (list / budget):
  --tz <IANA>           Display & fallback timezone (default: config or UTC)
  --format <fmt>        Output format: pretty (default), json, markdown
  --platform <ids>      Filter by comma-separated platform IDs (e.g. github-actions,crontab)

Options (diff):
  --dir <path>          Repository directory (default: ".")
  --tz <IANA>           Audit timezone for DST & monthly run math (default: config or UTC)
  --year <YYYY>         Year for DST simulation (default: current UTC year)
  --format <fmt>        Output format: pretty (default), json, markdown
  --ignore <ids>        Comma-separated rule IDs to ignore

Options (window):
  --from <ISO>          Window start timestamp (required, e.g. 2026-03-08T01:00Z)
  --to <ISO>            Window end timestamp (required, e.g. 2026-03-08T05:00Z)
  --tz <IANA>           Display & fallback timezone (default: config or UTC)
  --platform <ids>      Filter by comma-separated platform IDs
  --format <fmt>        Output format: pretty (default), json, markdown

Options (stagger):
  --tz <IANA>           Audit timezone for DST-safe staggering (default: config or UTC)
  --year <YYYY>         Year for DST transition checks (default: current UTC year)
  --step <minutes>      Minute spacing between staggered jobs (default: 7)
  --format <fmt>        Output format: pretty (default), json, markdown
  --apply               Apply unambiguous stagger edits to files in-place

Options (convert):
  --to <target>         Target dialect: posix, github-actions, aws-eventbridge, quartz, celery-beat, nomad
  --format <fmt>        Output format: pretty (default), json

Options (export):
  --format <fmt>        Export format: ics (default), csv, mermaid
  --from <ISO>          Start timestamp for ics/csv range (default: now)
  --days <N>            Number of days to export for ics/csv (default: 7)
  --tz <IANA>           Display & fallback timezone (default: config or UTC)
  --platform <ids>      Filter by comma-separated platform IDs
  --out <file>          Write output to a file instead of stdout

Options (init):
  --tz <IANA>           Default IANA timezone for .cronvetrc.json (default: detected or UTC)
  --strict              Enable strict mode in .cronvetrc.json
  --force               Overwrite an existing .cronvetrc.json

Options (report):
  --out <file>          Output HTML file path (default: cronvet-report.html)
  --tz <IANA>           Audit DST transitions against a timezone (e.g. America/New_York)
  --year <YYYY>         Year to simulate DST transitions (default: current UTC year)
  --ignore <ids>        Comma-separated rule IDs or names to ignore

Options (explain / next):
  --tz <IANA>           IANA timezone for output & DST checks (default: UTC)
  --year <YYYY>         Year for DST simulation (default: current UTC year)
  --count <N>           Number of upcoming runs to display (default: 5)

General:
  -h, --help            Show this help message
  -v, --version         Print version
`;
}

export interface CliIo {
  stdout: (msg: string) => void;
  stderr: (msg: string) => void;
  isTty?: boolean;
}

/**
 * Execute the CLI with custom argv and IO handlers (returns process exit code).
 * Exported for clean, fast unit testing without spawning a child process for every case.
 */
export function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (m) => process.stdout.write(`${m}\n`),
    stderr: (m) => process.stderr.write(`${m}\n`),
    isTty: Boolean(process.stdout.isTTY),
  },
): number {
  const { command, positionals, flags } = parseCliArgs(argv);

  if (flags.version || flags.v) {
    io.stdout(pkg.version);
    return 0;
  }

  if (flags.help || flags.h || command === 'help') {
    io.stdout(getHelpText());
    return 0;
  }

  const tzFlag = typeof flags.tz === 'string' ? flags.tz : undefined;
  if (tzFlag && !isValidTimeZone(tzFlag)) {
    io.stderr(`Error: Unknown IANA timezone "${tzFlag}". Example: America/New_York, Europe/London, UTC.`);
    return 2;
  }

  const yearFlag =
    typeof flags.year === 'string'
      ? Number.parseInt(flags.year, 10)
      : new Date().getUTCFullYear();
  if (Number.isNaN(yearFlag) || yearFlag < 1970 || yearFlag > 2100) {
    io.stderr(`Error: Invalid --year "${String(flags.year)}". Expected a year between 1970 and 2100.`);
    return 2;
  }

  if (command === 'list') {
    const targetDir = resolve(positionals[0] ?? '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const platformFilter =
      typeof flags.platform === 'string'
        ? new Set(
            flags.platform
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean),
          )
        : null;

    let projectConfig: CronvetConfig;
    try {
      projectConfig = loadProjectConfig(targetDir).config;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    const defaultTz = tzFlag ?? projectConfig.timeZone ?? 'UTC';
    const scan = scanDirectory(targetDir, undefined, projectConfig.exclude ?? []);
    const filteredJobs = platformFilter
      ? scan.jobs.filter((j) => platformFilter.has(j.platform.toLowerCase()))
      : scan.jobs;

    const entries: ListedSchedule[] = filteredJobs.map((job) => {
      const parsed = parseCron(job.expression);
      const effectiveTz =
        (job.timeZoneSource === 'explicit' ||
          job.platform === 'aws-eventbridge' ||
          job.platform === 'celery-beat' ||
          job.platform === 'serverless' ||
          job.platform === 'nomad' ||
          job.platform === 'terraform') &&
        job.timeZone
          ? job.timeZone
          : defaultTz;
      let meaning = 'Invalid cron expression';
      let nextRun = '—';
      if (parsed.ok) {
        meaning = explainCron(job.expression);
        const runs = getNextRuns(parsed.cron, { count: 1, timeZone: effectiveTz });
        nextRun = runs[0] ? formatZonedDate(runs[0], effectiveTz) : 'Never (unreachable date)';
      }
      return {
        file: job.file,
        line: job.line,
        platform: job.platform,
        ...(job.jobName ? { jobName: job.jobName } : {}),
        expression: job.expression,
        timeZone: effectiveTz,
        meaning,
        nextRun,
      };
    });

    if (format === 'json') {
      io.stdout(JSON.stringify({ filesScanned: scan.filesScanned, schedules: entries }, null, 2));
    } else if (format === 'markdown') {
      io.stdout(formatListMarkdown(entries, scan.filesScanned));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatListPretty(entries, scan.filesScanned, useColor));
    } else {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty, json, or markdown.`);
      return 2;
    }
    return 0;
  }

  if (command === 'init') {
    const targetDir = resolve(positionals[0] ?? '.');
    const configPath = join(targetDir, '.cronvetrc.json');

    if (existsSync(configPath) && !flags.force) {
      io.stderr(
        `Error: ${configPath} already exists. Pass --force to overwrite it.`,
      );
      return 1;
    }

    const scan = scanDirectory(targetDir);
    const explicitTz = scan.jobs.find(
      (j) =>
        j.timeZoneSource === 'explicit' &&
        j.timeZone !== undefined &&
        isValidTimeZone(j.timeZone),
    )?.timeZone;
    const resolvedTz = tzFlag ?? explicitTz ?? 'UTC';

    const config: CronvetConfig = {
      timeZone: resolvedTz,
      strict: Boolean(flags.strict),
      ignoreRules: [],
      exclude: [],
    };

    mkdirSync(targetDir, { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

    io.stdout(`Created ${configPath}`);
    if (scan.jobs.length > 0) {
      const platforms = [...new Set(scan.jobs.map((j) => j.platform))].sort();
      io.stdout(
        `Detected ${scan.jobs.length} schedule(s) across ${scan.filesScanned} file(s) (${platforms.join(', ')}).`,
      );
    } else {
      io.stdout(`No scheduled jobs detected yet in ${targetDir}.`);
    }
    io.stdout('Run "cronvet check" to audit your schedules.');
    return 0;
  }

  if (command === 'check') {
    const targetDir = positionals[0] ?? '.';
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const ignoreRules =
      typeof flags.ignore === 'string'
        ? flags.ignore
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    let configStrict = false;
    try {
      configStrict = Boolean(loadProjectConfig(resolve(targetDir)).config.strict);
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    const strict = Boolean(flags.strict) || configStrict;

    let failOn: FailOnLevel;
    if (flags['fail-on'] !== undefined) {
      const rawFailOn =
        typeof flags['fail-on'] === 'string' ? flags['fail-on'].toLowerCase() : '';
      if (!VALID_FAIL_ON.has(rawFailOn as FailOnLevel)) {
        io.stderr(
          `Error: Unknown --fail-on "${String(flags['fail-on'])}". Expected error, warning, info, or none.`,
        );
        return 2;
      }
      failOn = rawFailOn as FailOnLevel;
    } else {
      failOn = strict ? 'warning' : 'error';
    }

    let result: CheckResult;
    try {
      result = checkProject(targetDir, {
        timeZone: tzFlag,
        year: typeof flags.year === 'string' ? yearFlag : undefined,
        ignoreRules,
      });
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    if (format === 'json') {
      io.stdout(JSON.stringify(result, null, 2));
    } else if (format === 'github') {
      const output = formatGitHubActions(result.diagnostics);
      if (output) io.stdout(output);
    } else if (format === 'markdown') {
      io.stdout(formatMarkdown(result));
    } else if (format === 'sarif') {
      io.stdout(formatSarif(result, { version: pkg.version }));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatPretty(result, useColor));
    } else {
      io.stderr(
        `Error: Unknown --format "${format}". Expected pretty, json, github, markdown, or sarif.`,
      );
      return 2;
    }

    if (failOn === 'none') return 0;
    if (result.errorCount > 0) return 1;
    if ((failOn === 'warning' || failOn === 'info') && result.warningCount > 0) return 1;
    if (failOn === 'info' && result.infoCount > 0) return 1;
    return 0;
  }

  if (command === 'report') {
    const targetDir = positionals[0] ?? '.';
    const outPath = resolve(
      typeof flags.out === 'string' ? flags.out : 'cronvet-report.html',
    );
    const ignoreRules =
      typeof flags.ignore === 'string'
        ? flags.ignore
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    const result = checkProject(targetDir, {
      timeZone: tzFlag,
      year: yearFlag,
      ignoreRules,
    });

    const html = generateHtmlReport(result, {
      timeZone: tzFlag,
      year: yearFlag,
    });

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, html, 'utf8');
    io.stdout(
      `cronvet report written to ${outPath} (${result.jobs.length} schedule(s), ${result.errorCount} error(s), ${result.warningCount} warning(s)).`,
    );
    return 0;
  }

  if (command === 'explain') {
    const expr = positionals[0];
    if (!expr) {
      io.stderr('Error: Missing cron expression. Usage: cronvet explain "0 9 * * 1-5"');
      return 2;
    }

    const parsed = parseCron(expr);
    if (!parsed.ok) {
      io.stderr(`Invalid cron expression "${expr}": ${parsed.error}`);
      return 1;
    }

    const tz = tzFlag ?? 'UTC';
    const count =
      typeof flags.count === 'string' ? Math.max(1, Number.parseInt(flags.count, 10) || 5) : 5;

    io.stdout(`Expression : ${parsed.cron.raw}`);
    if (parsed.cron.isAlias) {
      io.stdout(`Normalized : ${parsed.cron.normalized}`);
    }
    io.stdout(`Meaning    : ${explainCron(expr)}`);
    io.stdout(`Timezone   : ${tz}`);

    if (!parsed.cron.dayOfMonth.isWildcard && !parsed.cron.dayOfWeek.isWildcard) {
      io.stdout(
        'Warning    : Both day-of-month and day-of-week are set (POSIX uses OR logic, not AND).',
      );
    }

    const dstIssues = findDstIssues(parsed.cron, tz, yearFlag);
    if (dstIssues.length > 0) {
      io.stdout(`DST (${yearFlag}) : ${dstIssues.length} hazard(s) detected:`);
      for (const issue of dstIssues.slice(0, 5)) {
        const label =
          issue.kind === 'spring-forward-skip'
            ? 'SKIPPED (nonexistent local time)'
            : 'DOUBLE-RUN RISK (ambiguous local time)';
        io.stdout(`  - ${issue.date} ${issue.wallTime} — ${label}`);
      }
    } else {
      io.stdout(`DST (${yearFlag}) : No DST skips or double-runs in ${tz}.`);
    }

    const runs = getNextRuns(parsed.cron, { count, timeZone: tz });
    io.stdout(`Next ${runs.length} run(s):`);
    if (runs.length === 0) {
      io.stdout('  (none within the next 4 years)');
    } else {
      for (const r of runs) {
        io.stdout(`  - ${formatZonedDate(r, tz)}`);
      }
    }
    return 0;
  }

  if (command === 'diff') {
    const rawFirst = positionals[0];
    if (!rawFirst) {
      io.stderr('Error: Missing base git ref. Usage: cronvet diff main [HEAD] [--dir .] [--format markdown]');
      return 2;
    }

    let baseRef = rawFirst;
    let headRef = positionals[1];
    if (!headRef && rawFirst.includes('..')) {
      const dotParts = rawFirst.split('..');
      if (dotParts[0]) {
        baseRef = dotParts[0];
        headRef = dotParts[1] || undefined;
      }
    }

    const targetDir = resolve(typeof flags.dir === 'string' ? flags.dir : '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const ignoreRules =
      typeof flags.ignore === 'string'
        ? flags.ignore
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    let diffResult: ScheduleDiffResult;
    try {
      diffResult = diffGitSchedules(targetDir, {
        baseRef,
        headRef,
        timeZone: tzFlag,
        year: typeof flags.year === 'string' ? yearFlag : undefined,
        ignoreRules,
      });
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    if (format === 'json') {
      io.stdout(JSON.stringify(diffResult, null, 2));
    } else if (format === 'markdown') {
      io.stdout(formatDiffMarkdown(diffResult));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatDiffPretty(diffResult, useColor));
    } else {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty, json, or markdown.`);
      return 2;
    }
    return 0;
  }

  if (command === 'budget') {
    const targetDir = resolve(positionals[0] ?? '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const platformFilter =
      typeof flags.platform === 'string'
        ? new Set(
            flags.platform
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean),
          )
        : null;

    let projectConfig: CronvetConfig;
    try {
      projectConfig = loadProjectConfig(targetDir).config;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    const scan = scanDirectory(targetDir, undefined, projectConfig.exclude ?? []);
    const filteredJobs = platformFilter
      ? scan.jobs.filter((j) => platformFilter.has(j.platform.toLowerCase()))
      : scan.jobs;
    const displayTz = tzFlag ?? projectConfig.timeZone ?? 'UTC';
    const budget = calculateScheduleBudget(filteredJobs, {
      timeZone: displayTz,
      year: yearFlag,
    });

    if (format === 'json') {
      io.stdout(JSON.stringify(budget, null, 2));
    } else if (format === 'markdown') {
      io.stdout(formatBudgetMarkdown(budget));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatBudgetPretty(budget, useColor));
    } else {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty, json, or markdown.`);
      return 2;
    }
    return 0;
  }

  if (command === 'window') {
    const targetDir = resolve(positionals[0] ?? '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const rawFrom = typeof flags.from === 'string' ? flags.from : undefined;
    const rawTo = typeof flags.to === 'string' ? flags.to : undefined;

    if (!rawFrom || !rawTo) {
      io.stderr(
        'Error: Both --from and --to timestamps are required. Usage: cronvet window . --from 2026-03-08T01:00Z --to 2026-03-08T05:00Z',
      );
      return 2;
    }

    const start = parseWindowTimestamp(rawFrom);
    if (!start) {
      io.stderr(`Error: Invalid --from timestamp "${rawFrom}". Expected ISO-8601 format (e.g. 2026-03-08T01:00Z).`);
      return 2;
    }
    const end = parseWindowTimestamp(rawTo);
    if (!end) {
      io.stderr(`Error: Invalid --to timestamp "${rawTo}". Expected ISO-8601 format (e.g. 2026-03-08T05:00Z).`);
      return 2;
    }
    if (start.getTime() > end.getTime()) {
      io.stderr('Error: --from timestamp must be earlier than or equal to --to.');
      return 2;
    }

    let projectConfig: CronvetConfig;
    try {
      projectConfig = loadProjectConfig(targetDir).config;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    const platformFilter =
      typeof flags.platform === 'string'
        ? new Set(
            flags.platform
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean),
          )
        : null;

    const scan = scanDirectory(targetDir, undefined, projectConfig.exclude ?? []);
    const filteredJobs = platformFilter
      ? scan.jobs.filter((j) => platformFilter.has(j.platform.toLowerCase()))
      : scan.jobs;
    const displayTz = tzFlag ?? projectConfig.timeZone ?? 'UTC';
    const result = analyzeWindow(filteredJobs, { start, end, timeZone: displayTz });

    if (format === 'json') {
      io.stdout(JSON.stringify(result, null, 2));
    } else if (format === 'markdown') {
      io.stdout(formatWindowMarkdown(result));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatWindowPretty(result, useColor));
    } else {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty, json, or markdown.`);
      return 2;
    }
    return 0;
  }

  if (command === 'convert') {
    const expr = positionals[0];
    if (!expr) {
      io.stderr('Error: Missing cron expression. Usage: cronvet convert "0 9 * * 1-5" --to aws-eventbridge');
      return 2;
    }
    const rawTarget = typeof flags.to === 'string' ? flags.to.toLowerCase() : '';
    if (!VALID_CONVERT_TARGETS.includes(rawTarget as ConvertTarget)) {
      io.stderr(
        `Error: Missing or unsupported --to target "${rawTarget}". Expected one of: ${VALID_CONVERT_TARGETS.join(', ')}.`,
      );
      return 2;
    }
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const converted = convertCron(expr, rawTarget as ConvertTarget);

    if (format === 'json') {
      io.stdout(JSON.stringify(converted, null, 2));
      return converted.ok ? 0 : 1;
    }
    if (format !== 'pretty') {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty or json.`);
      return 2;
    }
    if (!converted.ok) {
      io.stderr(`Conversion failed: ${converted.error}`);
      return 1;
    }

    io.stdout(`Source  : ${converted.source}`);
    io.stdout(`Target  : ${converted.target}`);
    io.stdout(`Output  : ${converted.output}`);
    io.stdout(`Meaning : ${converted.meaning}`);
    for (const w of converted.warnings) {
      io.stdout(`Note    : ${w}`);
    }
    return 0;
  }

  if (command === 'stagger') {
    const targetDir = resolve(positionals[0] ?? '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'pretty';
    const stepMinutes =
      typeof flags.step === 'string' ? Number.parseInt(flags.step, 10) : 7;
    if (Number.isNaN(stepMinutes) || stepMinutes < 1 || stepMinutes > 30) {
      io.stderr(`Error: Invalid --step "${String(flags.step)}". Expected an integer between 1 and 30.`);
      return 2;
    }

    let projectConfig: CronvetConfig;
    try {
      projectConfig = loadProjectConfig(targetDir).config;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    const scan = scanDirectory(targetDir, undefined, projectConfig.exclude ?? []);
    const auditTz = tzFlag ?? projectConfig.timeZone;
    const plan = suggestStaggeredSchedules(scan.jobs, {
      timeZone: auditTz,
      year: yearFlag,
      stepMinutes,
    });

    const applyResult = flags.apply ? applyStaggerPlan(targetDir, plan) : null;

    if (format === 'json') {
      io.stdout(
        JSON.stringify(
          applyResult ? { ...plan, applied: applyResult.applied, failed: applyResult.failed } : plan,
          null,
          2,
        ),
      );
    } else if (format === 'markdown') {
      io.stdout(formatStaggerMarkdown(plan));
    } else if (format === 'pretty') {
      const useColor = Boolean(io.isTty) && !flags['no-color'];
      io.stdout(formatStaggerPretty(plan, useColor));
      if (applyResult) {
        io.stdout('');
        io.stdout(
          `Applied ${applyResult.applied.length} edit(s)${applyResult.failed.length > 0 ? `, ${applyResult.failed.length} failed` : ''}.`,
        );
        for (const fail of applyResult.failed) {
          io.stderr(`Could not apply ${fail.suggestion.file}:${fail.suggestion.line}: ${fail.reason}`);
        }
      }
    } else {
      io.stderr(`Error: Unknown --format "${format}". Expected pretty, json, or markdown.`);
      return 2;
    }
    return applyResult && applyResult.failed.length > 0 ? 1 : 0;
  }

  if (command === 'export') {
    const targetDir = resolve(positionals[0] ?? '.');
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'ics';
    if (!VALID_EXPORT_FORMATS.includes(format as ExportFormat)) {
      io.stderr(
        `Error: Unknown --format "${format}". Expected one of: ${VALID_EXPORT_FORMATS.join(', ')}.`,
      );
      return 2;
    }

    let fromDate: Date | undefined;
    if (typeof flags.from === 'string') {
      const parsedFrom = parseWindowTimestamp(flags.from);
      if (!parsedFrom) {
        io.stderr(`Error: Invalid --from timestamp "${flags.from}". Expected ISO-8601 format.`);
        return 2;
      }
      fromDate = parsedFrom;
    }

    const days = typeof flags.days === 'string' ? Number.parseInt(flags.days, 10) : 7;
    if (Number.isNaN(days) || days < 1 || days > 365) {
      io.stderr(`Error: Invalid --days "${String(flags.days)}". Expected an integer between 1 and 365.`);
      return 2;
    }

    let projectConfig: CronvetConfig;
    try {
      projectConfig = loadProjectConfig(targetDir).config;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }

    const platformFilter =
      typeof flags.platform === 'string'
        ? new Set(
            flags.platform
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean),
          )
        : null;

    const scan = scanDirectory(targetDir, undefined, projectConfig.exclude ?? []);
    const filteredJobs = platformFilter
      ? scan.jobs.filter((j) => platformFilter.has(j.platform.toLowerCase()))
      : scan.jobs;
    const displayTz = tzFlag ?? projectConfig.timeZone ?? 'UTC';
    const exported = exportSchedules(filteredJobs, {
      format: format as ExportFormat,
      from: fromDate,
      days,
      timeZone: displayTz,
    });

    if (exported.truncated) {
      io.stderr('Warning: Export truncated at 200 events per job. Use a shorter date range to include all runs.');
    }
    if (typeof flags.out === 'string') {
      const outPath = resolve(flags.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, exported.content, 'utf8');
      io.stdout(
        `cronvet exported ${exported.eventCount} ${exported.format} entry(s) from ${exported.jobCount} schedule(s) to ${outPath}.`,
      );
    } else {
      io.stdout(exported.content.trimEnd());
    }
    return 0;
  }

  if (command === 'next') {
    const expr = positionals[0];
    if (!expr) {
      io.stderr('Error: Missing cron expression. Usage: cronvet next "*/15 * * * *"');
      return 2;
    }

    const parsed = parseCron(expr);
    if (!parsed.ok) {
      io.stderr(`Invalid cron expression "${expr}": ${parsed.error}`);
      return 1;
    }

    const tz = tzFlag ?? 'UTC';
    const count =
      typeof flags.count === 'string' ? Math.max(1, Number.parseInt(flags.count, 10) || 5) : 5;
    const runs = getNextRuns(parsed.cron, { count, timeZone: tz });

    if (runs.length === 0) {
      io.stdout('No upcoming runs found within the next 4 years.');
      return 0;
    }
    for (const r of runs) {
      io.stdout(formatZonedDate(r, tz));
    }
    return 0;
  }

  io.stderr(`Error: Unknown command "${command}". Run "cronvet --help" for usage.`);
  return 2;
}

// Run when invoked directly as a CLI binary (handles direct node calls and npm/npx symlinks)
function isInvokedDirectly(): boolean {
  if (typeof process === 'undefined' || !process.argv[1]) return false;
  try {
    const currentFile = realpathSync(fileURLToPath(import.meta.url));
    const entryFile = realpathSync(process.argv[1]);
    return currentFile === entryFile;
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'mcp' && !argv.includes('--help') && !argv.includes('-h')) {
    void startMcpServer();
  } else {
    const code = runCli(argv);
    process.exitCode = code;
  }
}

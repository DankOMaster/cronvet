#!/usr/bin/env node

import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkProject,
  explainCron,
  findDstIssues,
  formatSarif,
  formatZonedDate,
  generateHtmlReport,
  getNextRuns,
  isValidTimeZone,
  loadProjectConfig,
  parseCron,
  scanDirectory,
} from './index.js';
import type { CronvetConfig } from './index.js';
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

  const booleanFlags = new Set(['strict', 'force', 'help', 'h', 'version', 'v', 'no-color']);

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

function getHelpText(): string {
  return `cronvet v${pkg.version} — Cross-platform cron linter & DST simulator

Usage:
  cronvet check [dir] [options]       Scan a repo for cron bugs, DST hazards & collisions
  cronvet list [dir] [options]        List all discovered schedules with next run & meaning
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

Options (list):
  --tz <IANA>           Display next runs in a timezone (default: config or UTC)
  --format <fmt>        Output format: pretty (default), json, markdown
  --platform <ids>      Filter by comma-separated platform IDs (e.g. github-actions,crontab)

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
  const code = runCli(process.argv.slice(2));
  process.exitCode = code;
}

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadProjectConfig, matchesExcludePattern } from './config.js';
import { BUILTIN_EXTRACTORS, extractFromContent, scanDirectory } from './extractors/index.js';
import { explainCron, parseCron } from './parser.js';
import { runRules } from './rules/index.js';
import { applyInlineSuppressions } from './suppression.js';
import type { CronJobEntry, Extractor, LintDiagnostic, ParsedCron, Platform } from './types.js';
import { getRunsInRange, resolveJobTimeZone } from './window.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  '.terraform',
  'vendor',
  'target',
]);

export interface MonthlyRunsOptions {
  /** Calendar year (default: current UTC year). */
  year?: number;
  /** 1-indexed calendar month 1-12 (default: 1 = 31-day reference month, or pass current month). */
  month?: number;
  /** IANA timezone for evaluation (default: "UTC"). */
  timeZone?: string;
}

/**
 * Compute exact run count of `cron` over a full calendar month (`year`/`month`,
 * defaulting to a standard 30-day month: June of the current year) in `timeZone`.
 */
export function estimateMonthlyRuns(
  cron: ParsedCron,
  options: MonthlyRunsOptions = {},
): number {
  const year = options.year ?? new Date().getUTCFullYear();
  const month = options.month ?? 6; // 30-day standard month when unspecified
  const timeZone = options.timeZone ?? 'UTC';
  const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
  const end = new Date(Date.UTC(year, month, 1, 0, 0, 0) - 60_000);
  // A 31-day month has at most 44,640 minutes
  const { runs } = getRunsInRange(cron, { start, end, timeZone, maxRuns: 45_000 });
  return runs.length;
}

export interface DiffAddedRemovedJob {
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  expression: string;
  timeZone: string;
  meaning: string;
  monthlyRuns: number;
}

export interface DiffModifiedJob {
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  beforeExpression: string;
  afterExpression: string;
  beforeTimeZone: string;
  afterTimeZone: string;
  beforeMeaning: string;
  afterMeaning: string;
  beforeMonthlyRuns: number;
  afterMonthlyRuns: number;
  monthlyRunsDelta: number;
}

export interface ScheduleDiffResult {
  baseRef: string;
  headRef: string;
  timeZone: string;
  year: number;
  added: DiffAddedRemovedJob[];
  removed: DiffAddedRemovedJob[];
  modified: DiffModifiedJob[];
  unchangedCount: number;
  totalBaseMonthlyRuns: number;
  totalHeadMonthlyRuns: number;
  monthlyRunsDelta: number;
  newDiagnostics: LintDiagnostic[];
  resolvedDiagnostics: LintDiagnostic[];
}

export interface DiffSchedulesOptions {
  baseRef?: string;
  headRef?: string;
  timeZone?: string;
  year?: number;
  month?: number;
  ignoreRules?: string[];
}

function diagnosticFingerprint(d: LintDiagnostic): string {
  return `${d.ruleId}::${d.file}::${d.expression}::${d.message}`;
}

function buildIdentityKeys(jobs: CronJobEntry[]): Map<CronJobEntry, string> {
  const counts = new Map<string, number>();
  const rawKeys = jobs.map((j) =>
    j.jobName ? `${j.platform}::${j.file}::name:${j.jobName}` : `${j.platform}::${j.file}`,
  );
  for (const k of rawKeys) {
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  const seenPerKey = new Map<string, number>();
  const result = new Map<CronJobEntry, string>();
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]!;
    const baseKey = rawKeys[i]!;
    const idx = seenPerKey.get(baseKey) ?? 0;
    seenPerKey.set(baseKey, idx + 1);
    const uniqueKey = (counts.get(baseKey) ?? 0) > 1 ? `${baseKey}#${idx}` : baseKey;
    result.set(job, uniqueKey);
  }
  return result;
}

function computeJobMonthlyRuns(
  job: CronJobEntry,
  fallbackTz: string,
  year: number,
  month: number,
): { tz: string; runs: number; meaning: string } {
  const tz = resolveJobTimeZone(job, fallbackTz);
  const parsed = parseCron(job.expression);
  if (!parsed.ok) {
    return { tz, runs: 0, meaning: 'Invalid cron expression' };
  }
  return {
    tz,
    runs: estimateMonthlyRuns(parsed.cron, { year, month, timeZone: tz }),
    meaning: explainCron(job.expression),
  };
}

/**
 * Diff two sets of scheduled jobs and compute added/removed/modified entries,
 * monthly execution volume delta, and newly introduced vs resolved diagnostics.
 */
export function diffSchedules(
  baseJobs: CronJobEntry[],
  headJobs: CronJobEntry[],
  options: DiffSchedulesOptions = {},
): ScheduleDiffResult {
  const timeZone = options.timeZone ?? 'UTC';
  const year = options.year ?? new Date().getUTCFullYear();
  const month = options.month ?? 6;

  const baseKeys = buildIdentityKeys(baseJobs);
  const headKeys = buildIdentityKeys(headJobs);

  const baseByKey = new Map<string, CronJobEntry>();
  for (const [job, key] of baseKeys.entries()) {
    baseByKey.set(key, job);
  }
  const headByKey = new Map<string, CronJobEntry>();
  for (const [job, key] of headKeys.entries()) {
    headByKey.set(key, job);
  }

  const added: DiffAddedRemovedJob[] = [];
  const removed: DiffAddedRemovedJob[] = [];
  const modified: DiffModifiedJob[] = [];
  let unchangedCount = 0;
  let totalBaseMonthlyRuns = 0;
  let totalHeadMonthlyRuns = 0;

  for (const [key, baseJob] of baseByKey.entries()) {
    const baseInfo = computeJobMonthlyRuns(baseJob, timeZone, year, month);
    totalBaseMonthlyRuns += baseInfo.runs;

    const headJob = headByKey.get(key);
    if (!headJob) {
      removed.push({
        file: baseJob.file,
        line: baseJob.line,
        platform: baseJob.platform,
        ...(baseJob.jobName ? { jobName: baseJob.jobName } : {}),
        expression: baseJob.expression,
        timeZone: baseInfo.tz,
        meaning: baseInfo.meaning,
        monthlyRuns: baseInfo.runs,
      });
      continue;
    }

    const headInfo = computeJobMonthlyRuns(headJob, timeZone, year, month);
    totalHeadMonthlyRuns += headInfo.runs;

    if (baseJob.expression !== headJob.expression || baseInfo.tz !== headInfo.tz) {
      modified.push({
        file: headJob.file,
        line: headJob.line,
        platform: headJob.platform,
        ...(headJob.jobName ? { jobName: headJob.jobName } : {}),
        beforeExpression: baseJob.expression,
        afterExpression: headJob.expression,
        beforeTimeZone: baseInfo.tz,
        afterTimeZone: headInfo.tz,
        beforeMeaning: baseInfo.meaning,
        afterMeaning: headInfo.meaning,
        beforeMonthlyRuns: baseInfo.runs,
        afterMonthlyRuns: headInfo.runs,
        monthlyRunsDelta: headInfo.runs - baseInfo.runs,
      });
    } else {
      unchangedCount++;
    }
  }

  for (const [key, headJob] of headByKey.entries()) {
    if (baseByKey.has(key)) continue;
    const headInfo = computeJobMonthlyRuns(headJob, timeZone, year, month);
    totalHeadMonthlyRuns += headInfo.runs;
    added.push({
      file: headJob.file,
      line: headJob.line,
      platform: headJob.platform,
      ...(headJob.jobName ? { jobName: headJob.jobName } : {}),
      expression: headJob.expression,
      timeZone: headInfo.tz,
      meaning: headInfo.meaning,
      monthlyRuns: headInfo.runs,
    });
  }

  const baseDiags = runRules(baseJobs, {
    timeZone: options.timeZone,
    year,
    ignoreRules: options.ignoreRules,
  });
  const headDiags = runRules(headJobs, {
    timeZone: options.timeZone,
    year,
    ignoreRules: options.ignoreRules,
  });

  const baseDiagSet = new Set(baseDiags.map(diagnosticFingerprint));
  const headDiagSet = new Set(headDiags.map(diagnosticFingerprint));

  const newDiagnostics = headDiags.filter((d) => !baseDiagSet.has(diagnosticFingerprint(d)));
  const resolvedDiagnostics = baseDiags.filter((d) => !headDiagSet.has(diagnosticFingerprint(d)));

  return {
    baseRef: options.baseRef ?? 'base',
    headRef: options.headRef ?? 'head',
    timeZone,
    year,
    added,
    removed,
    modified,
    unchangedCount,
    totalBaseMonthlyRuns,
    totalHeadMonthlyRuns,
    monthlyRunsDelta: totalHeadMonthlyRuns - totalBaseMonthlyRuns,
    newDiagnostics,
    resolvedDiagnostics,
  };
}

function hasIgnoredDirSegment(relativePath: string): boolean {
  return relativePath.split('/').some((seg) => IGNORED_DIRS.has(seg));
}

/**
 * Scan all schedule files at a given git ref (e.g. `main`, `HEAD~1`, commit SHA)
 * without modifying the working tree.
 */
export function scanGitRef(
  rootDir: string,
  gitRef: string,
  options: { exclude?: string[]; extractors?: readonly Extractor[] } = {},
): { filesScanned: number; jobs: CronJobEntry[] } {
  const absRoot = resolve(rootDir);
  const extractors = options.extractors ?? BUILTIN_EXTRACTORS;
  const excludePatterns = options.exclude ?? [];

  let treeOut: string;
  try {
    treeOut = execFileSync('git', ['ls-tree', '-r', '--name-only', gitRef], {
      cwd: absRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read git ref "${gitRef}" in ${absRoot}: ${msg}`);
  }

  const files = treeOut
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);

  const jobs: CronJobEntry[] = [];
  let filesScanned = 0;

  for (const relPath of files) {
    if (hasIgnoredDirSegment(relPath)) continue;
    if (excludePatterns.some((pat) => matchesExcludePattern(relPath, pat))) continue;
    if (!extractors.some((ex) => ex.matches(relPath))) continue;

    let content: string;
    try {
      content = execFileSync('git', ['show', `${gitRef}:${relPath}`], {
        cwd: absRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      continue;
    }

    filesScanned++;
    const extracted = extractFromContent(content, relPath, extractors);
    if (extracted.length > 0) {
      jobs.push(...applyInlineSuppressions(content, extracted));
    }
  }

  return { filesScanned, jobs };
}

export interface DiffGitOptions {
  baseRef: string;
  /** Optional target git ref. Omit to compare against the live working tree. */
  headRef?: string;
  timeZone?: string;
  year?: number;
  month?: number;
  ignoreRules?: string[];
  exclude?: string[];
}

/**
 * Compare scheduled jobs between `baseRef` and either `headRef` or the current working tree.
 */
export function diffGitSchedules(
  rootDir: string,
  options: DiffGitOptions,
): ScheduleDiffResult {
  const absRoot = resolve(rootDir);
  const { config } = loadProjectConfig(absRoot);
  const effectiveExclude = [...(config.exclude ?? []), ...(options.exclude ?? [])];
  const effectiveIgnore = [...(config.ignoreRules ?? []), ...(options.ignoreRules ?? [])];
  const effectiveTz = options.timeZone ?? config.timeZone;
  const effectiveYear = options.year ?? config.year;

  const baseScan = scanGitRef(absRoot, options.baseRef, { exclude: effectiveExclude });
  const headScan = options.headRef
    ? scanGitRef(absRoot, options.headRef, { exclude: effectiveExclude })
    : scanDirectory(absRoot, undefined, effectiveExclude);

  return diffSchedules(baseScan.jobs, headScan.jobs, {
    baseRef: options.baseRef,
    headRef: options.headRef ?? 'WORKING_TREE',
    timeZone: effectiveTz,
    year: effectiveYear,
    month: options.month,
    ignoreRules: effectiveIgnore,
  });
}

export interface PlatformBudgetRow {
  platform: Platform;
  jobCount: number;
  monthlyRuns: number;
  annualRuns: number;
}

export interface JobBudgetRow {
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  expression: string;
  timeZone: string;
  meaning: string;
  monthlyRuns: number;
  annualRuns: number;
}

export interface ScheduleBudgetResult {
  timeZone: string;
  year: number;
  totalJobs: number;
  totalMonthlyRuns: number;
  totalAnnualRuns: number;
  byPlatform: PlatformBudgetRow[];
  jobs: JobBudgetRow[];
}

/**
 * Estimate monthly (30-day) and annual execution volume across every scheduled job in a repository.
 */
export function calculateScheduleBudget(
  jobs: CronJobEntry[],
  options: { timeZone?: string; year?: number; month?: number } = {},
): ScheduleBudgetResult {
  const timeZone = options.timeZone ?? 'UTC';
  const year = options.year ?? new Date().getUTCFullYear();
  const month = options.month ?? 6;

  const jobRows: JobBudgetRow[] = [];
  const platformTotals = new Map<Platform, PlatformBudgetRow>();
  let totalMonthlyRuns = 0;

  for (const job of jobs) {
    const info = computeJobMonthlyRuns(job, timeZone, year, month);
    const annualRuns = Math.round((info.runs / 30) * 365);
    totalMonthlyRuns += info.runs;

    jobRows.push({
      file: job.file,
      line: job.line,
      platform: job.platform,
      ...(job.jobName ? { jobName: job.jobName } : {}),
      expression: job.expression,
      timeZone: info.tz,
      meaning: info.meaning,
      monthlyRuns: info.runs,
      annualRuns,
    });

    const existing = platformTotals.get(job.platform);
    if (existing) {
      existing.jobCount++;
      existing.monthlyRuns += info.runs;
      existing.annualRuns += annualRuns;
    } else {
      platformTotals.set(job.platform, {
        platform: job.platform,
        jobCount: 1,
        monthlyRuns: info.runs,
        annualRuns,
      });
    }
  }

  jobRows.sort((a, b) => b.monthlyRuns - a.monthlyRuns || a.file.localeCompare(b.file) || a.line - b.line);
  const byPlatform = [...platformTotals.values()].sort(
    (a, b) => b.monthlyRuns - a.monthlyRuns || a.platform.localeCompare(b.platform),
  );

  return {
    timeZone,
    year,
    totalJobs: jobs.length,
    totalMonthlyRuns,
    totalAnnualRuns: Math.round((totalMonthlyRuns / 30) * 365),
    byPlatform,
    jobs: jobRows,
  };
}

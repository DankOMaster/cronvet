import { explainCron, matchesDateParts, parseCron } from './parser.js';
import { formatZonedDate, getZonedParts } from './simulator.js';
import type { CronJobEntry, ParsedCron, Platform } from './types.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

export interface RunsInRangeOptions {
  /** Inclusive start instant of the window. */
  start: Date;
  /** Inclusive end instant of the window. */
  end: Date;
  /** IANA timezone for evaluating the cron expression (default: "UTC"). */
  timeZone?: string;
  /** Safety cap on returned timestamps per job (default: 500). */
  maxRuns?: number;
}

export interface RunsInRangeResult {
  runs: Date[];
  truncated: boolean;
}

/**
 * Compute all UTC instants when `cron` fires inside `[start, end]` (inclusive)
 * in `timeZone`, using DST-safe coarse jumping.
 */
export function getRunsInRange(
  cron: ParsedCron,
  options: RunsInRangeOptions,
): RunsInRangeResult {
  const { start, end } = options;
  const timeZone = options.timeZone ?? 'UTC';
  const maxRuns = options.maxRuns ?? 500;

  if (maxRuns <= 0 || start.getTime() > end.getTime()) {
    return { runs: [], truncated: false };
  }

  // First whole minute >= start.getTime()
  let cursorMs = Math.ceil(start.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE;
  const limitMs = Math.floor(end.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE;

  const runs: Date[] = [];
  let truncated = false;

  const monthSet = new Set(cron.month.values);
  const hourSet = new Set(cron.hour.values);
  const domWild = cron.dayOfMonth.isWildcard;
  const dowWild = cron.dayOfWeek.isWildcard;
  const domSet = new Set(cron.dayOfMonth.values);
  const dowSet = new Set(cron.dayOfWeek.values);

  const dayMatches = (day: number, dow: number): boolean => {
    if (!domWild && !dowWild) return domSet.has(day) || dowSet.has(dow);
    return domSet.has(day) && dowSet.has(dow);
  };

  while (cursorMs <= limitMs) {
    const parts = getZonedParts(new Date(cursorMs), timeZone);

    if (!monthSet.has(parts.month)) {
      const remainingDaysInMonth = 28 - parts.day;
      if (remainingDaysInMonth > 2) {
        cursorMs += (remainingDaysInMonth - 1) * MS_PER_DAY;
      } else {
        cursorMs += 6 * MS_PER_HOUR;
      }
      cursorMs = Math.floor(cursorMs / MS_PER_MINUTE) * MS_PER_MINUTE;
      continue;
    }

    if (!dayMatches(parts.day, parts.dayOfWeek)) {
      const minutesLeftToday = (23 - parts.hour) * 60 + (60 - parts.minute);
      const safeJumpMinutes = Math.max(1, minutesLeftToday - 60);
      cursorMs += safeJumpMinutes * MS_PER_MINUTE;
      continue;
    }

    if (!hourSet.has(parts.hour)) {
      const minutesLeftInHour = 60 - parts.minute;
      const safeJump = Math.min(30, Math.max(1, minutesLeftInHour));
      cursorMs += safeJump * MS_PER_MINUTE;
      continue;
    }

    if (matchesDateParts(cron, parts)) {
      if (runs.length >= maxRuns) {
        truncated = true;
        break;
      }
      runs.push(new Date(cursorMs));
    }
    cursorMs += MS_PER_MINUTE;
  }

  return { runs, truncated };
}

/**
 * Parse a user-supplied ISO timestamp string into a UTC `Date`.
 * Accepts full ISO-8601 strings with offsets (`2026-03-08T01:00:00-05:00`, `2026-03-08T06:00Z`),
 * or offset-free strings (`2026-03-08`, `2026-03-08T02:00`, `2026-03-08 02:00`) interpreted as UTC.
 */
export function parseWindowTimestamp(input: string): Date | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const normalized = trimmed.includes(' ') && !trimmed.includes('T')
    ? trimmed.replace(' ', 'T')
    : trimmed;

  // Date-only YYYY-MM-DD -> start of UTC day
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    const d = new Date(`${normalized}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Date+time without explicit timezone offset -> treat as UTC
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const candidate = hasOffset ? normalized : `${normalized}Z`;
  const d = new Date(candidate);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function resolveJobTimeZone(job: CronJobEntry, fallbackTimeZone: string): string {
  if (
    (job.timeZoneSource === 'explicit' ||
      job.platform === 'aws-eventbridge' ||
      job.platform === 'celery-beat' ||
      job.platform === 'serverless' ||
      job.platform === 'nomad' ||
      job.platform === 'terraform') &&
    job.timeZone
  ) {
    return job.timeZone;
  }
  if (job.timeZoneSource === 'platform-default' && job.timeZone) {
    return job.timeZone;
  }
  return fallbackTimeZone;
}

export interface WindowFiring {
  utcIso: string;
  zonedTime: string;
  displayTime: string;
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  expression: string;
  jobTimeZone: string;
  meaning: string;
}

export interface WindowJobSummary {
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  expression: string;
  jobTimeZone: string;
  meaning: string;
  firingCount: number;
  truncated: boolean;
  firstFiringUtc?: string;
  lastFiringUtc?: string;
}

export interface WindowAnalysisResult {
  startUtc: string;
  endUtc: string;
  displayTimeZone: string;
  totalJobsScanned: number;
  affectedJobCount: number;
  totalFirings: number;
  truncated: boolean;
  byJob: WindowJobSummary[];
  firings: WindowFiring[];
}

export interface WindowAnalysisOptions {
  start: Date;
  end: Date;
  /** Timezone used for display timestamps and inferred-timezone jobs (default: "UTC"). */
  timeZone?: string;
  /** Maximum firings collected per job (default: 200). */
  maxRunsPerJob?: number;
}

/**
 * Determine which scheduled jobs fire during a given `[start, end]` maintenance or ops window.
 */
export function analyzeWindow(
  jobs: CronJobEntry[],
  options: WindowAnalysisOptions,
): WindowAnalysisResult {
  const displayTimeZone = options.timeZone ?? 'UTC';
  const maxRunsPerJob = options.maxRunsPerJob ?? 200;

  const byJob: WindowJobSummary[] = [];
  const firings: WindowFiring[] = [];
  let truncated = false;

  for (const job of jobs) {
    const parsed = parseCron(job.expression);
    if (!parsed.ok) continue;

    const jobTz = resolveJobTimeZone(job, displayTimeZone);
    const { runs, truncated: jobTruncated } = getRunsInRange(parsed.cron, {
      start: options.start,
      end: options.end,
      timeZone: jobTz,
      maxRuns: maxRunsPerJob,
    });

    if (runs.length === 0) continue;
    if (jobTruncated) truncated = true;

    const meaning = explainCron(job.expression);
    byJob.push({
      file: job.file,
      line: job.line,
      platform: job.platform,
      ...(job.jobName ? { jobName: job.jobName } : {}),
      expression: job.expression,
      jobTimeZone: jobTz,
      meaning,
      firingCount: runs.length,
      truncated: jobTruncated,
      firstFiringUtc: runs[0]!.toISOString(),
      lastFiringUtc: runs[runs.length - 1]!.toISOString(),
    });

    for (const run of runs) {
      firings.push({
        utcIso: run.toISOString(),
        zonedTime: formatZonedDate(run, jobTz),
        displayTime: formatZonedDate(run, displayTimeZone),
        file: job.file,
        line: job.line,
        platform: job.platform,
        ...(job.jobName ? { jobName: job.jobName } : {}),
        expression: job.expression,
        jobTimeZone: jobTz,
        meaning,
      });
    }
  }

  firings.sort((a, b) => a.utcIso.localeCompare(b.utcIso) || a.file.localeCompare(b.file) || a.line - b.line);
  byJob.sort((a, b) => b.firingCount - a.firingCount || a.file.localeCompare(b.file) || a.line - b.line);

  return {
    startUtc: options.start.toISOString(),
    endUtc: options.end.toISOString(),
    displayTimeZone,
    totalJobsScanned: jobs.length,
    affectedJobCount: byJob.length,
    totalFirings: firings.length,
    truncated,
    byJob,
    firings,
  };
}

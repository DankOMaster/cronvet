import { matchesDateParts } from './parser.js';
import type {
  DstIssue,
  DstTransition,
  ParsedCron,
  Platform,
  ZonedDateParts,
} from './types.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();
const transitionCache = new Map<string, DstTransition[]>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Validate whether a string is a recognized IANA timezone identifier
 * (e.g. "UTC", "America/New_York", "Europe/London").
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    getFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert a UTC `Date` instant into wall-clock date/time components in `timeZone`.
 */
export function getZonedParts(date: Date, timeZone: string): ZonedDateParts {
  const parts = getFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number.parseInt(part.value, 10);
        break;
      case 'month':
        month = Number.parseInt(part.value, 10);
        break;
      case 'day':
        day = Number.parseInt(part.value, 10);
        break;
      case 'hour':
        // Node's h23 can rarely emit "24" on older ICU; normalize to 0 defensively.
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case 'minute':
        minute = Number.parseInt(part.value, 10);
        break;
      case 'weekday':
        dayOfWeek = WEEKDAY_TO_INDEX[part.value] ?? 0;
        break;
    }
  }

  return { year, month, day, hour, minute, dayOfWeek };
}

/**
 * Return the UTC offset in minutes at a specific instant in `timeZone`.
 * Example: America/New_York EST = -300, EDT = -240, Asia/Kolkata = +330.
 */
export function getUtcOffsetMinutes(date: Date, timeZone: string): number {
  const p = getZonedParts(date, timeZone);
  // Treat the wall-clock fields as if they were UTC, then subtract the real UTC ms.
  const wallAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
  const roundedRealUtcMs = Math.floor(date.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE;
  return Math.round((wallAsUtcMs - roundedRealUtcMs) / MS_PER_MINUTE);
}

/**
 * Advance a wall-clock `ZonedDateParts` by `deltaMinutes` using pure calendar math
 * (used to enumerate nonexistent wall-clock minutes during a spring-forward gap).
 */
function addWallMinutes(base: ZonedDateParts, deltaMinutes: number): ZonedDateParts {
  const fakeUtc = new Date(
    Date.UTC(base.year, base.month - 1, base.day, base.hour, base.minute + deltaMinutes),
  );
  return {
    year: fakeUtc.getUTCFullYear(),
    month: fakeUtc.getUTCMonth() + 1,
    day: fakeUtc.getUTCDate(),
    hour: fakeUtc.getUTCHours(),
    minute: fakeUtc.getUTCMinutes(),
    dayOfWeek: fakeUtc.getUTCDay(),
  };
}

/**
 * Find every Daylight Saving Time (or timezone offset) transition occurring in `timeZone`
 * during the given calendar `year`, along with the exact wall-clock minutes skipped or repeated.
 */
export function findDstTransitions(timeZone: string, year: number): DstTransition[] {
  const cacheKey = `${timeZone}:${year}`;
  const cached = transitionCache.get(cacheKey);
  if (cached) return cached;

  const transitions: DstTransition[] = [];

  // Probe from Dec 31 of previous year to Jan 2 of next year so UTC±14 zones never miss edge transitions.
  const startUtcMs = Date.UTC(year - 1, 11, 31, 0, 0, 0);
  const endUtcMs = Date.UTC(year + 1, 0, 2, 0, 0, 0);

  let prevMs = startUtcMs;
  let prevOffset = getUtcOffsetMinutes(new Date(prevMs), timeZone);

  for (let probeMs = startUtcMs + MS_PER_DAY; probeMs <= endUtcMs; probeMs += MS_PER_DAY) {
    const probeOffset = getUtcOffsetMinutes(new Date(probeMs), timeZone);

    if (probeOffset !== prevOffset) {
      // Binary-search to the exact minute where the offset switches.
      let lo = prevMs;
      let hi = probeMs;
      while (hi - lo > MS_PER_MINUTE) {
        const mid = lo + Math.floor((hi - lo) / (2 * MS_PER_MINUTE)) * MS_PER_MINUTE;
        const midOffset = getUtcOffsetMinutes(new Date(mid), timeZone);
        if (midOffset === prevOffset) {
          lo = mid;
        } else {
          hi = mid;
        }
      }

      const utcInstant = new Date(hi);
      const beforeParts = getZonedParts(new Date(hi - MS_PER_MINUTE), timeZone);
      const afterParts = getZonedParts(utcInstant, timeZone);

      // Only record transitions whose local wall-clock date falls in the requested year.
      if (beforeParts.year === year || afterParts.year === year) {
        const delta = probeOffset - prevOffset;
        const affectedMinutes: ZonedDateParts[] = [];

        if (delta > 0) {
          // Spring forward: wall-clock minutes from (before + 1 min) for `delta` minutes do NOT exist.
          for (let i = 1; i <= delta; i++) {
            affectedMinutes.push(addWallMinutes(beforeParts, i));
          }
          transitions.push({
            kind: 'spring-forward',
            utcInstant,
            offsetBeforeMinutes: prevOffset,
            offsetAfterMinutes: probeOffset,
            affectedMinutes,
          });
        } else {
          // Fall back: wall-clock minutes starting at `afterParts` for `|delta|` minutes occur TWICE.
          const overlapCount = Math.abs(delta);
          for (let i = 0; i < overlapCount; i++) {
            affectedMinutes.push(addWallMinutes(afterParts, i));
          }
          transitions.push({
            kind: 'fall-back',
            utcInstant,
            offsetBeforeMinutes: prevOffset,
            offsetAfterMinutes: probeOffset,
            affectedMinutes,
          });
        }
      }
    }

    prevMs = probeMs;
    prevOffset = probeOffset;
  }

  transitionCache.set(cacheKey, transitions);
  return transitions;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function findJobDstIssues(
  cron: ParsedCron,
  timeZone: string,
  year: number,
  platform: Platform,
): DstIssue[] {
  const issues = findDstIssues(cron, timeZone, year);
  // EventBridge Scheduler invokes a repeated local time only once.
  return platform === 'aws-eventbridge'
    ? issues.filter((issue) => issue.kind !== 'fall-back-double')
    : issues;
}

/**
 * Inspect whether `cron` collides with any DST spring-forward skip or fall-back double-run
 * in `timeZone` during `year`.
 */
export function findDstIssues(
  cron: ParsedCron,
  timeZone: string,
  year: number,
): DstIssue[] {
  const transitions = findDstTransitions(timeZone, year);
  const issues: DstIssue[] = [];

  for (const t of transitions) {
    for (const wall of t.affectedMinutes) {
      if (matchesDateParts(cron, wall)) {
        issues.push({
          kind: t.kind === 'spring-forward' ? 'spring-forward-skip' : 'fall-back-double',
          date: `${wall.year}-${pad2(wall.month)}-${pad2(wall.day)}`,
          wallTime: `${pad2(wall.hour)}:${pad2(wall.minute)}`,
          timeZone,
          offsetBeforeMinutes: t.offsetBeforeMinutes,
          offsetAfterMinutes: t.offsetAfterMinutes,
        });
      }
    }
  }

  return issues;
}

export interface NextRunsOptions {
  /** Starting point (next runs are strictly after `from`). Defaults to `new Date()`. */
  from?: Date;
  /** Number of upcoming run timestamps to compute. Defaults to 5. */
  count?: number;
  /** IANA timezone for evaluation. Defaults to `"UTC"`. */
  timeZone?: string;
  /** Maximum years to search forward before giving up (handles leap years & impossible dates). Defaults to 4. */
  maxYears?: number;
}

/**
 * Compute the next `count` UTC instants when `cron` will fire in `timeZone`.
 *
 * Uses safe coarse jumping over non-matching months/days/hours so even sparse schedules
 * (like Feb 29 leap-day jobs) resolve in a few milliseconds while remaining 100% DST-accurate.
 */
export function getNextRuns(
  cron: ParsedCron,
  options: NextRunsOptions = {},
): Date[] {
  const from = options.from ?? new Date();
  const count = options.count ?? 5;
  const timeZone = options.timeZone ?? 'UTC';
  const maxYears = options.maxYears ?? 4;

  if (count <= 0) return [];

  // Start at the next whole minute strictly after `from`.
  let cursorMs = Math.floor(from.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE + MS_PER_MINUTE;
  const limitMs = cursorMs + maxYears * 366 * MS_PER_DAY;
  const results: Date[] = [];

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

  while (cursorMs <= limitMs && results.length < count) {
    const parts = getZonedParts(new Date(cursorMs), timeZone);

    // 1. Month mismatch -> jump safely by 12 hours (never skips a short day or timezone boundary)
    //    or directly by days if far from month end.
    if (!monthSet.has(parts.month)) {
      const remainingDaysInMonth = 28 - parts.day;
      if (remainingDaysInMonth > 2) {
        cursorMs += (remainingDaysInMonth - 1) * MS_PER_DAY;
      } else {
        cursorMs += 6 * MS_PER_HOUR;
      }
      // Align back to whole minute
      cursorMs = Math.floor(cursorMs / MS_PER_MINUTE) * MS_PER_MINUTE;
      continue;
    }

    // 2. Day mismatch -> advance close to next local midnight (conservative jump for DST safety).
    if (!dayMatches(parts.day, parts.dayOfWeek)) {
      const minutesLeftToday = (23 - parts.hour) * 60 + (60 - parts.minute);
      // Subtract 60 min buffer in case a DST spring-forward shortens the day by 1 hour.
      const safeJumpMinutes = Math.max(1, minutesLeftToday - 60);
      cursorMs += safeJumpMinutes * MS_PER_MINUTE;
      continue;
    }

    // 3. Hour mismatch -> advance to start of next hour (with 1-minute floor for 30-min DST zones).
    if (!hourSet.has(parts.hour)) {
      const minutesLeftInHour = 60 - parts.minute;
      // Use at most 30 minutes jump to stay accurate even in half-hour DST zones (e.g. Lord Howe).
      const safeJump = Math.min(30, Math.max(1, minutesLeftInHour));
      cursorMs += safeJump * MS_PER_MINUTE;
      continue;
    }

    // 4. Minute match check
    if (matchesDateParts(cron, parts)) {
      results.push(new Date(cursorMs));
    }
    cursorMs += MS_PER_MINUTE;
  }

  return results;
}

/**
 * Estimate the minimum interval (in minutes) between consecutive firings of `cron`.
 * Returns `null` if fewer than 2 runs exist within 4 years.
 */
export function estimateMinIntervalMinutes(
  cron: ParsedCron,
  year: number = new Date().getUTCFullYear(),
): number | null {
  const runs = getNextRuns(cron, {
    from: new Date(Date.UTC(year, 0, 1, 0, 0, 0) - MS_PER_MINUTE),
    count: 60,
    timeZone: 'UTC',
    maxYears: 4,
  });

  if (runs.length < 2) return null;

  let minDiff = Infinity;
  for (let i = 1; i < runs.length; i++) {
    const diffMinutes = Math.round(
      (runs[i]!.getTime() - runs[i - 1]!.getTime()) / MS_PER_MINUTE,
    );
    if (diffMinutes < minDiff) {
      minDiff = diffMinutes;
    }
  }
  return Number.isFinite(minDiff) ? minDiff : null;
}

/**
 * Format a `Date` as an ISO-like wall-clock string in `timeZone`
 * (e.g. "2026-03-08 03:00 America/New_York (UTC-04:00)").
 */
export function formatZonedDate(date: Date, timeZone: string): string {
  const p = getZonedParts(date, timeZone);
  const offset = getUtcOffsetMinutes(date, timeZone);
  const sign = offset >= 0 ? '+' : '-';
  const absOffset = Math.abs(offset);
  const oh = pad2(Math.floor(absOffset / 60));
  const om = pad2(absOffset % 60);
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][p.dayOfWeek] ?? '';
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} (${dow}) ${pad2(p.hour)}:${pad2(p.minute)} ${timeZone} (UTC${sign}${oh}:${om})`;
}

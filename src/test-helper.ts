import { parseCron } from './parser.js';
import {
  estimateMinIntervalMinutes,
  findDstIssues,
  getNextRuns,
  isValidTimeZone,
} from './simulator.js';
import type { ParsedCron } from './types.js';

export class CronAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CronAssertionError';
  }
}

export interface CronExpectation {
  /** Assert that the cron expression parses cleanly. */
  toBeValid(): CronExpectation;
  /** Assert that the expression has zero DST skips or fall-back double-runs in `timeZone` during `year`. */
  toBeDstSafe(timeZone: string, year?: number): CronExpectation;
  /** Assert that consecutive runs are separated by at least `minutes` minutes. */
  toHaveMinInterval(minutes: number): CronExpectation;
  /** Assert that both day-of-month and day-of-week are not simultaneously restricted (no POSIX OR trap). */
  toAvoidDomDowOrTrap(): CronExpectation;
  /** Assert that the schedule fires at least `minRuns` times within `inDays` days from `from`. */
  toFireAtLeast(
    minRuns: number,
    options?: { inDays?: number; from?: Date; timeZone?: string },
  ): CronExpectation;
  /** Access the parsed cron AST if valid (throws if invalid). */
  readonly parsed: ParsedCron;
}

/**
 * Lightweight, framework-agnostic assertion helper for testing cron schedules
 * inside Vitest, Jest, or `node:test`.
 *
 * @example
 * ```ts
 * import { expectCron } from 'cronvet';
 *
 * expectCron('15 6 * * 1-5')
 *   .toBeValid()
 *   .toBeDstSafe('America/New_York', 2026)
 *   .toHaveMinInterval(60);
 * ```
 */
export function expectCron(expression: string): CronExpectation {
  const result = parseCron(expression);

  const requireValid = (): ParsedCron => {
    if (!result.ok) {
      throw new CronAssertionError(
        `Expected "${expression}" to be a valid cron expression, but parsing failed: ${result.error}`,
      );
    }
    return result.cron;
  };

  const api: CronExpectation = {
    get parsed(): ParsedCron {
      return requireValid();
    },

    toBeValid(): CronExpectation {
      requireValid();
      return api;
    },

    toBeDstSafe(
      timeZone: string,
      year: number = new Date().getUTCFullYear(),
    ): CronExpectation {
      const cron = requireValid();
      if (!isValidTimeZone(timeZone)) {
        throw new CronAssertionError(`Unknown IANA timezone "${timeZone}".`);
      }
      const issues = findDstIssues(cron, timeZone, year);
      if (issues.length > 0) {
        const summary = issues
          .slice(0, 3)
          .map((i) => `${i.kind} on ${i.date} at ${i.wallTime}`)
          .join('; ');
        throw new CronAssertionError(
          `Expected "${expression}" to be DST-safe in ${timeZone} (${year}), but found ${issues.length} issue(s): ${summary}`,
        );
      }
      return api;
    },

    toHaveMinInterval(minutes: number): CronExpectation {
      const cron = requireValid();
      const actual = estimateMinIntervalMinutes(cron);
      if (actual !== null && actual < minutes) {
        throw new CronAssertionError(
          `Expected "${expression}" to have minimum interval >= ${minutes}m, but it fires every ${actual}m.`,
        );
      }
      return api;
    },

    toAvoidDomDowOrTrap(): CronExpectation {
      const cron = requireValid();
      if (!cron.dayOfMonth.isWildcard && !cron.dayOfWeek.isWildcard) {
        throw new CronAssertionError(
          `Expected "${expression}" not to restrict both day-of-month ("${cron.dayOfMonth.raw}") and day-of-week ("${cron.dayOfWeek.raw}"), because POSIX evaluates them with OR instead of AND.`,
        );
      }
      return api;
    },

    toFireAtLeast(
      minRuns: number,
      options: { inDays?: number; from?: Date; timeZone?: string } = {},
    ): CronExpectation {
      const cron = requireValid();
      const inDays = options.inDays ?? 30;
      const from = options.from ?? new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));
      const timeZone = options.timeZone ?? 'UTC';
      const cutoffMs = from.getTime() + inDays * 86_400_000;

      const runs = getNextRuns(cron, {
        from,
        count: minRuns,
        timeZone,
        maxYears: Math.max(4, Math.ceil(inDays / 365) + 1),
      }).filter((d) => d.getTime() <= cutoffMs);

      if (runs.length < minRuns) {
        throw new CronAssertionError(
          `Expected "${expression}" to fire at least ${minRuns} time(s) within ${inDays} day(s), but it only fired ${runs.length} time(s).`,
        );
      }
      return api;
    },
  };

  return api;
}

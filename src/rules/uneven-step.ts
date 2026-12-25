import type { LintContext, LintDiagnostic, LintRule } from '../types.js';

const WILDCARD_STEP_RE = /^\*\/(\d+)$/;

const MINUTE_DIVISORS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30] as const;
const HOUR_DIVISORS = [1, 2, 3, 4, 6, 8, 12] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function findNearestDivisors(step: number, divisors: readonly number[]): number[] {
  let lower: number | undefined;
  let upper: number | undefined;

  for (const d of divisors) {
    if (d < step) {
      lower = d;
    } else if (d > step && upper === undefined) {
      upper = d;
    }
  }

  const out: number[] = [];
  if (lower !== undefined) out.push(lower);
  if (upper !== undefined) out.push(upper);
  return out;
}

function formatDivisorSuggestions(divisors: number[]): string {
  if (divisors.length === 1) {
    return `*/${divisors[0]!}`;
  }
  return divisors.map((d) => `*/${d}`).join(' or ');
}

/**
 * CV008 — Catches uneven wildcard step intervals (`*\/N`) in minute or hour fields
 * where `N` does not evenly divide 60 (minutes) or 24 (hours).
 *
 * Cron steps reset at `:00` / `00:00`, so `*\/45` fires at `:00` and `:45`
 * (alternating 45m and 15m gaps) instead of every 45 minutes.
 */
export const unevenStepRule: LintRule = {
  id: 'CV008',
  name: 'uneven-step',
  description:
    'Catch uneven */N step values in minute (60 % N !== 0) or hour (24 % N !== 0) fields that silently reset at :00 / 00:00.',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;

      // 1. Check minute wildcard step (`*/N` where 60 % N !== 0)
      const minMatch = WILDCARD_STEP_RE.exec(cron.minute.raw);
      if (minMatch) {
        const step = Number.parseInt(minMatch[1]!, 10);
        if (step > 0 && 60 % step !== 0) {
          const firingList = cron.minute.values.map((m) => `:${pad2(m)}`).join(', ');
          const nearest = findNearestDivisors(step, MINUTE_DIVISORS);
          const suggestions = formatDivisorSuggestions(nearest);

          if (cron.minute.values.length === 1) {
            diagnostics.push({
              ruleId: 'CV008',
              severity: 'warning',
              message: `Minute step "*/${step}" exceeds 60 and only fires at :00 (every 60m, not every ${step}m).`,
              hint: `Actual firing minute: ${firingList}. Cron resets every hour; use an even divisor like ${suggestions} or schedule via the hour field.`,
              file: job.file,
              line: job.line,
              expression: job.expression,
              platform: job.platform,
              jobName: job.jobName,
            });
          } else {
            const last = cron.minute.values[cron.minute.values.length - 1]!;
            const wrapGap = 60 - last;
            diagnostics.push({
              ruleId: 'CV008',
              severity: 'warning',
              message: `Minute step "*/${step}" does not evenly divide 60 and resets at :00, creating uneven ${step}m and ${wrapGap}m gaps.`,
              hint: `Actual firing minutes: ${firingList}. Use a clean divisor of 60 such as ${suggestions} for uniform intervals.`,
              file: job.file,
              line: job.line,
              expression: job.expression,
              platform: job.platform,
              jobName: job.jobName,
            });
          }
        }
      }

      // 2. Check hour wildcard step (`*/N` where 24 % N !== 0)
      const hourMatch = WILDCARD_STEP_RE.exec(cron.hour.raw);
      if (hourMatch) {
        const step = Number.parseInt(hourMatch[1]!, 10);
        if (step > 0 && 24 % step !== 0) {
          const singleMin =
            cron.minute.values.length === 1 ? pad2(cron.minute.values[0]!) : null;
          const firingList = cron.hour.values
            .map((h) => (singleMin !== null ? `${pad2(h)}:${singleMin}` : `${pad2(h)}:xx`))
            .join(', ');
          const nearest = findNearestDivisors(step, HOUR_DIVISORS);
          const suggestions = formatDivisorSuggestions(nearest);

          if (cron.hour.values.length === 1) {
            diagnostics.push({
              ruleId: 'CV008',
              severity: 'warning',
              message: `Hour step "*/${step}" exceeds 24 and only fires at 00:00 (every 24h, not every ${step}h).`,
              hint: `Actual firing hour: ${firingList}. Cron resets daily at 00:00; use a clean divisor like ${suggestions} or schedule via the day field.`,
              file: job.file,
              line: job.line,
              expression: job.expression,
              platform: job.platform,
              jobName: job.jobName,
            });
          } else {
            const last = cron.hour.values[cron.hour.values.length - 1]!;
            const wrapGap = 24 - last;
            diagnostics.push({
              ruleId: 'CV008',
              severity: 'warning',
              message: `Hour step "*/${step}" does not evenly divide 24 and resets at 00:00, creating uneven ${step}h and ${wrapGap}h gaps.`,
              hint: `Actual firing hours: ${firingList}. Use a clean divisor of 24 such as ${suggestions} for uniform intervals.`,
              file: job.file,
              line: job.line,
              expression: job.expression,
              platform: job.platform,
              jobName: job.jobName,
            });
          }
        }
      }
    }

    return diagnostics;
  },
};

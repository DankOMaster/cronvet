import type { LintContext, LintDiagnostic, LintRule } from '../types.js';

function suggestZeroMinute(rawExpression: string, fieldCount: 5 | 6): string {
  const parts = rawExpression.trim().split(/\s+/);
  if (fieldCount === 5 && parts.length === 5) {
    return ['0', ...parts.slice(1)].join(' ');
  }
  if (fieldCount === 6 && parts.length === 6) {
    return [parts[0]!, '0', ...parts.slice(2)].join(' ');
  }
  return '0 * * * *';
}

/**
 * CV009 — Catches the classic wildcard-minute footgun (`* 9 * * *` fires 60 times
 * between 09:00 and 09:59 instead of once at 09:00) and flags every-minute schedules
 * (`* * * * *` = 1,440 runs/day, 525,600 runs/year) for cost/rate-limit review.
 */
export const wildcardMinuteTrapRule: LintRule = {
  id: 'CV009',
  name: 'wildcard-minute-trap',
  description:
    'Catch wildcard minute (*) paired with a restricted hour (fires 60 times per hour) and flag every-minute schedules.',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;
      if (cron.isAlias) continue;

      const firesEveryMinuteOfHour = cron.minute.values.length === 60;
      if (!firesEveryMinuteOfHour) continue;

      // Case 1: Wildcard minute with a restricted hour (e.g. `* 9 * * *` or `* 2-4 * * 1-5`)
      if (!cron.hour.isWildcard) {
        const hours = cron.hour.values.length;
        const totalPerDay = hours * 60;
        const suggested = suggestZeroMinute(cron.raw, cron.fieldCount);
        diagnostics.push({
          ruleId: 'CV009',
          severity: 'warning',
          message: `Wildcard minute "${cron.minute.raw}" with restricted hour "${cron.hour.raw}" in "${job.expression}" fires every minute (${totalPerDay} times on each matching day) instead of once at :00.`,
          hint: `If you meant to run once at the top of the hour, change it to "${suggested}".`,
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
        continue;
      }

      // Case 2: Every single minute of every day (`* * * * *` or `*/1 * * * *`)
      if (
        cron.dayOfMonth.isWildcard &&
        cron.month.isWildcard &&
        cron.dayOfWeek.isWildcard
      ) {
        diagnostics.push({
          ruleId: 'CV009',
          severity: 'info',
          message: `Schedule "${job.expression}" runs every single minute (1,440 runs/day, 525,600 runs/year).`,
          hint: 'Verify idempotency, rate limits, and execution costs, or use a coarser interval like "*/5 * * * *".',
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      }
    }

    return diagnostics;
  },
};

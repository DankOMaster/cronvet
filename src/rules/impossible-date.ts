import type { LintContext, LintDiagnostic, LintRule } from '../types.js';

/** Maximum days possible in each calendar month (1-indexed; Feb = 29 in leap years). */
const MAX_DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const MONTH_NAMES = [
  '',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * CV002 — Detects cron expressions that target calendar dates which never exist
 * (e.g., Feb 30, Apr 31) or only exist on leap years (Feb 29).
 */
export const impossibleDateRule: LintRule = {
  id: 'CV002',
  name: 'impossible-date',
  description: 'Detect cron expressions that match nonexistent calendar dates (such as Feb 30 or Apr 31).',
  defaultSeverity: 'error',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;
      if (cron.dayOfMonth.isWildcard) continue;

      let hasAnyValidCalendarDate = false;
      let onlyLeapDay = true;

      for (const month of cron.month.values) {
        const maxDay = MAX_DAYS_IN_MONTH[month] ?? 31;
        for (const day of cron.dayOfMonth.values) {
          if (day <= maxDay) {
            hasAnyValidCalendarDate = true;
            if (!(month === 2 && day === 29)) {
              onlyLeapDay = false;
            }
          }
        }
      }

      if (!hasAnyValidCalendarDate) {
        const monthList = cron.month.values
          .map((m) => MONTH_NAMES[m] ?? String(m))
          .join(', ');

        // If dayOfWeek is ALSO restricted, POSIX OR semantics mean it still fires on dayOfWeek,
        // so the dayOfMonth portion is dead rather than completely preventing execution.
        const severity = cron.dayOfWeek.isWildcard ? 'error' : 'warning';
        diagnostics.push({
          ruleId: 'CV002',
          severity,
          message: cron.dayOfWeek.isWildcard
            ? `Schedule "${job.expression}" will never fire: day ${cron.dayOfMonth.raw} does not exist in ${monthList}.`
            : `Day-of-month "${cron.dayOfMonth.raw}" never exists in ${monthList} (job only fires via day-of-week "${cron.dayOfWeek.raw}").`,
          hint: 'Adjust the day-of-month field to a valid calendar day for the selected month(s).',
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      } else if (onlyLeapDay && cron.dayOfWeek.isWildcard) {
        diagnostics.push({
          ruleId: 'CV002',
          severity: 'info',
          message: `Schedule "${job.expression}" only matches February 29 (leap day) and will only run once every 4 years.`,
          hint: 'Confirm this is intentional; otherwise schedule on Feb 28 or Mar 1.',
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

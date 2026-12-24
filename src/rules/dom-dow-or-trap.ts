import type { LintContext, LintDiagnostic, LintRule } from '../types.js';

/**
 * CV003 — Catches the classic POSIX cron footgun where setting BOTH day-of-month
 * and day-of-week acts as logical OR instead of logical AND.
 *
 * Example: `0 9 13 * 5` runs every Friday AND every 13th of the month, NOT only Friday the 13th.
 */
export const domDowOrTrapRule: LintRule = {
  id: 'CV003',
  name: 'dom-dow-or-trap',
  description: 'Warn when both day-of-month and day-of-week are restricted (POSIX evaluates them with OR, not AND).',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;
      if (!cron.dayOfMonth.isWildcard && !cron.dayOfWeek.isWildcard) {
        diagnostics.push({
          ruleId: 'CV003',
          severity: 'warning',
          message: `Both day-of-month ("${cron.dayOfMonth.raw}") and day-of-week ("${cron.dayOfWeek.raw}") are restricted in "${job.expression}". Standard POSIX cron runs when EITHER matches (OR), not both (AND).`,
          hint: 'If you want AND semantics (e.g. "first Monday of the month"), keep one field as "*" and check the other condition inside your job script.',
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

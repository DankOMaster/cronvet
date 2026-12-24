import type { LintContext, LintDiagnostic, LintRule } from '../types.js';

/**
 * CV001 — Reports syntactically invalid or out-of-range cron expressions.
 */
export const invalidSyntaxRule: LintRule = {
  id: 'CV001',
  name: 'invalid-syntax',
  description: 'Detect malformed cron expressions, invalid ranges, and unsupported Quartz tokens.',
  defaultSeverity: 'error',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (parsed && !parsed.ok) {
        diagnostics.push({
          ruleId: 'CV001',
          severity: 'error',
          message: `Invalid cron expression "${job.expression}": ${parsed.error}`,
          hint: 'Use standard 5-field POSIX cron syntax: "<minute> <hour> <day-of-month> <month> <day-of-week>".',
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

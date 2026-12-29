import type { CronJobEntry, LintContext, LintDiagnostic, LintRule } from '../types.js';

/**
 * CV007 — Detects exact duplicate cron schedules declared multiple times in the
 * same config file for the same job/target (e.g. copy-paste errors in workflow
 * `schedule:` lists or `wrangler.toml` `crons`).
 */
export const duplicateScheduleRule: LintRule = {
  id: 'CV007',
  name: 'duplicate-schedule',
  description: 'Warn when identical normalized cron schedules are duplicated in the same file/target.',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    const seen = new Map<string, CronJobEntry>();

    for (const job of context.jobs) {
      // Static Celery calls have no resolved task identity. Equal schedules in
      // one Python file may belong to different tasks (CV006 still applies).
      if (job.platform === 'celery-beat' && !job.jobName) continue;
      // Static Node, Go, and Spring calls do not resolve callback identity either; equal schedules
      // may target different jobs. CV006 still detects coincident schedules.
      if ((job.platform === 'node-cron' || job.platform === 'go-cron' || job.platform === 'spring-scheduled') && !job.jobName) continue;

      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const key = `${job.file}::${job.jobName ?? ''}::${job.timeZone ?? ''}::${parsed.cron.normalized}`;
      const first = seen.get(key);

      if (first) {
        diagnostics.push({
          ruleId: 'CV007',
          severity: 'warning',
          message: `Duplicate schedule "${job.expression}" (normalized "${parsed.cron.normalized}") already declared at ${first.file}:${first.line}.`,
          hint: 'Remove the duplicate entry so the job does not fire redundantly.',
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      } else {
        seen.set(key, job);
      }
    }

    return diagnostics;
  },
};

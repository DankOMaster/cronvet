import { findJobDstIssues, findDstTransitions, getZonedParts } from '../simulator.js';
import type { LintContext, LintDiagnostic, LintRule, Platform } from '../types.js';

const UTC_ONLY_PLATFORMS = new Set<Platform>([
  'github-actions',
  'vercel',
  'cloudflare-workers',
  'render',
  'netlify',
  'aws-eventbridge',
  'serverless',
  'nomad',
  'celery-beat',
  'terraform',
]);

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * CV004 — Detects Daylight Saving Time (DST) hazards:
 * 1. For timezone-aware jobs: flags exact spring-forward skipped runs and fall-back double-runs.
 * 2. For UTC-only platforms when `--tz <IANA>` is specified: warns that the job's local
 *    wall-clock execution time shifts by 1 hour twice a year during DST transitions.
 */
export const dstTransitionRule: LintRule = {
  id: 'CV004',
  name: 'dst-transition',
  description: 'Detect DST spring-forward skips, fall-back double-runs, and UTC-to-local drift.',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;
      const auditTz =
        job.timeZoneSource === 'explicit' && job.timeZone
          ? job.timeZone
          : context.timeZone;

      if (!auditTz || auditTz.toUpperCase() === 'UTC' || auditTz.toUpperCase() === 'ETC/UTC') {
        continue;
      }

      // Case A: Platform runs strictly in UTC, but user wants to audit local wall-clock impact.
      if (UTC_ONLY_PLATFORMS.has(job.platform) && job.timeZoneSource !== 'explicit') {
        const transitions = findDstTransitions(auditTz, context.year);
        if (transitions.length === 0) continue;

        // Only warn for fixed-hour jobs (hourly/every-N-minutes jobs naturally run continuously).
        if (!cron.hour.isWildcard && cron.hour.values.length <= 4) {
          const sampleHour = cron.hour.values[0]!;
          const sampleMin = cron.minute.values[0] ?? 0;

          // Compare local time in January (standard/summer) vs July (opposite DST phase)
          const janLocal = getZonedParts(
            new Date(Date.UTC(context.year, 0, 15, sampleHour, sampleMin)),
            auditTz,
          );
          const julLocal = getZonedParts(
            new Date(Date.UTC(context.year, 6, 15, sampleHour, sampleMin)),
            auditTz,
          );

          const janTime = `${pad2(janLocal.hour)}:${pad2(janLocal.minute)}`;
          const julTime = `${pad2(julLocal.hour)}:${pad2(julLocal.minute)}`;

          if (janTime !== julTime) {
            diagnostics.push({
              ruleId: 'CV004',
              severity: 'info',
              message: `${job.platform === 'nomad' ? 'nomad uses UTC when time_zone is omitted' : job.platform === 'celery-beat' ? 'celery-beat defaults to UTC when timezone is omitted' : `${job.platform} runs strictly in UTC`}: "${job.expression}" shifts in ${auditTz} between ${janTime} (Jan) and ${julTime} (Jul) due to DST.`,
              hint: `If this job must always fire at a fixed local wall-clock hour in ${auditTz}, guard the local hour in code or schedule both candidate UTC hours with an idempotent check.`,
              file: job.file,
              line: job.line,
              expression: job.expression,
              platform: job.platform,
              jobName: job.jobName,
            });
          }
        }
        continue;
      }

      // Case B: Schedule executes in a DST-observing IANA timezone -> check exact skipped/doubled runs.
      const issues = findJobDstIssues(cron, auditTz, context.year, job.platform);
      if (issues.length === 0) continue;

      const skips = issues.filter((i) => i.kind === 'spring-forward-skip');
      const doubles = issues.filter((i) => i.kind === 'fall-back-double');

      if (skips.length > 0) {
        const first = skips[0]!;
        const extra = skips.length > 1 ? ` (+${skips.length - 1} more in ${context.year})` : '';
        diagnostics.push({
          ruleId: 'CV004',
          severity: 'warning',
          message: (job.platform === 'node-cron' || job.platform === 'spring-scheduled')
              ? `DST spring-forward gap in ${auditTz}: "${job.expression}" targets nonexistent wall time ${first.date} ${first.wallTime}${extra}; the library/version determines whether execution is skipped or shifted.`
              : job.platform === 'systemd'
                ? `DST spring-forward gap in ${auditTz}: "${job.expression}" targets nonexistent wall time ${first.date} ${first.wallTime}${extra}; actual systemd activation depends on the timer and runtime settings.`
                : `DST spring-forward skip in ${auditTz}: "${job.expression}" targets nonexistent wall time ${first.date} ${first.wallTime}${extra}.`,
          hint: 'Avoid scheduling critical jobs during the 01:00–03:59 local DST window, or run schedules in UTC.',
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      }

      if (doubles.length > 0) {
        const first = doubles[0]!;
        const extra = doubles.length > 1 ? ` (+${doubles.length - 1} more in ${context.year})` : '';
        diagnostics.push({
          ruleId: 'CV004',
          severity: 'warning',
          message: (job.platform === 'node-cron' || job.platform === 'spring-scheduled')
              ? `DST fall-back overlap in ${auditTz}: "${job.expression}" targets ambiguous wall time ${first.date} ${first.wallTime}${extra}; the library/version determines whether execution repeats or is suppressed.`
              : job.platform === 'systemd'
                ? `DST fall-back overlap in ${auditTz}: "${job.expression}" targets ambiguous wall time ${first.date} ${first.wallTime}${extra}; actual systemd activation depends on the timer and runtime settings.`
                : `DST fall-back overlap in ${auditTz}: "${job.expression}" targets ambiguous wall time ${first.date} ${first.wallTime} and may fire twice${extra}.`,
          hint: 'Ensure the job handler is strictly idempotent, move it outside the DST overlap hour, or schedule in UTC.',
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

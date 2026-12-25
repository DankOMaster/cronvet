import { estimateMinIntervalMinutes } from '../simulator.js';
import type { LintContext, LintDiagnostic, LintRule, Platform } from '../types.js';

const FIVE_FIELD_ONLY_PLATFORMS = new Set<Platform>([
  'github-actions',
  'vercel',
  'cloudflare-workers',
  'kubernetes',
  'gitlab-ci',
  'render',
  'pg-cron',
  'netlify',
  'terraform',
]);

const NO_ALIAS_PLATFORMS = new Set<Platform>([
  'github-actions',
  'vercel',
  'render',
  'pg-cron',
  'terraform',
]);

/**
 * CV005 — Enforces real-world platform-specific cron limitations and reliability traps:
 * - 6-field (seconds) cron rejected on GitHub Actions, Vercel, Cloudflare Workers.
 * - `@daily`/`@hourly` aliases rejected on GitHub Actions and Vercel.
 * - GitHub Actions minimum 5-minute schedule interval.
 * - GitHub Actions `:00` top-of-hour queue congestion advisory.
 */
export const platformLimitsRule: LintRule = {
  id: 'CV005',
  name: 'platform-limits',
  description: 'Catch platform-specific cron incompatibilities (6-field cron, unsupported @aliases, and minimum interval limits).',
  defaultSeverity: 'error',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (!parsed || !parsed.ok) continue;

      const { cron } = parsed;

      // 1. 6-field cron (with seconds) is rejected by GitHub Actions, Vercel, and Cloudflare Workers.
      if (cron.fieldCount === 6 && FIVE_FIELD_ONLY_PLATFORMS.has(job.platform)) {
        diagnostics.push({
          ruleId: 'CV005',
          severity: 'error',
          message: `${job.platform} only supports 5-field POSIX cron, but "${job.expression}" has 6 fields (seconds are not supported).`,
          hint: 'Remove the leading seconds field so the expression has 5 space-separated fields.',
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      }

      // 2. Shorthand aliases (@daily, @hourly, etc.) are unsupported on GitHub Actions & Vercel.
      if (cron.isAlias && NO_ALIAS_PLATFORMS.has(job.platform)) {
        diagnostics.push({
          ruleId: 'CV005',
          severity: 'error',
          message: `${job.platform} does not support cron alias "${job.expression}".`,
          hint: `Replace "${job.expression}" with its standard 5-field equivalent "${cron.normalized}".`,
          file: job.file,
          line: job.line,
          expression: job.expression,
          platform: job.platform,
          jobName: job.jobName,
        });
      }

      // 3. GitHub Actions minimum 5-minute interval & top-of-hour queue congestion.
      if (job.platform === 'github-actions' && cron.fieldCount === 5) {
        const minInterval = estimateMinIntervalMinutes(cron, context.year);
        if (minInterval !== null && minInterval < 5) {
          diagnostics.push({
            ruleId: 'CV005',
            severity: 'warning',
            message: `GitHub Actions enforces a 5-minute minimum schedule interval, but "${job.expression}" fires every ${minInterval} minute(s) and will be silently delayed or dropped.`,
            hint: 'Change the schedule to run at most every 5 minutes (e.g., "*/5 * * * *").',
            file: job.file,
            line: job.line,
            expression: job.expression,
            platform: job.platform,
            jobName: job.jobName,
          });
        }

        // Top-of-hour (:00) advisory for non-frequent GitHub Actions workflows
        if (
          cron.minute.values.length === 1 &&
          cron.minute.values[0] === 0 &&
          (!cron.hour.isWildcard || cron.hour.hasStep)
        ) {
          diagnostics.push({
            ruleId: 'CV005',
            severity: 'info',
            message: `GitHub Actions workflow "${job.expression}" runs at minute :00, when GitHub's scheduler experiences peak load and queue delays.`,
            hint: 'Offset the minute to an off-peak value (e.g., minute 17 or 37) for more predictable start times.',
            file: job.file,
            line: job.line,
            expression: job.expression,
            platform: job.platform,
            jobName: job.jobName,
          });
        }
      }

      // 4. Kubernetes CronJob without explicit spec.timeZone inherits kube-controller-manager local TZ.
      if (job.platform === 'kubernetes' && job.timeZoneSource !== 'explicit') {
        diagnostics.push({
          ruleId: 'CV005',
          severity: 'info',
          message: `Kubernetes CronJob "${job.jobName ?? job.expression}" omits spec.timeZone and will inherit the cluster controller's local timezone.`,
          hint: 'Set an explicit IANA spec.timeZone (e.g., "Etc/UTC" or "America/New_York") so behavior is consistent across clusters.',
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

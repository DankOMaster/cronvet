import { sameSystemdUnit } from '../extractors/systemd.js';
import type { CronJobEntry, LintContext, LintDiagnostic, LintRule, ParsedCron } from '../types.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function setsIntersect(a: number[], b: number[]): boolean {
  const setA = new Set(a);
  return b.some((v) => setA.has(v));
}

function jobsCanCollide(a: ParsedCron, b: ParsedCron): { hour: number; minute: number } | null {
  if (!setsIntersect(a.month.values, b.month.values)) return null;

  // Check if calendar days can ever overlap
  const dayOverlap =
    setsIntersect(a.dayOfMonth.values, b.dayOfMonth.values) &&
    setsIntersect(a.dayOfWeek.values, b.dayOfWeek.values);
  if (!dayOverlap) return null;

  // Only flag fixed/sparse schedules (avoid noisy warnings for two "* * * * *" jobs)
  const aFrequent = a.hour.values.length > 6 && a.minute.values.length > 4;
  const bFrequent = b.hour.values.length > 6 && b.minute.values.length > 4;
  if (aFrequent || bFrequent) return null;

  for (const hour of a.hour.values) {
    if (!b.hour.values.includes(hour)) continue;
    for (const minute of a.minute.values) {
      if (b.minute.values.includes(minute)) {
        return { hour, minute };
      }
    }
  }
  return null;
}

/**
 * CV006 — Detects "thundering herd" collisions when multiple scheduled jobs across
 * the same repository fire at the exact same minute (e.g., multiple `0 0 * * *` midnight jobs).
 */
export const thunderingHerdRule: LintRule = {
  id: 'CV006',
  name: 'thundering-herd',
  description: 'Warn when multiple scheduled jobs in a repository fire at the exact same minute.',
  defaultSeverity: 'warning',

  check(context: LintContext): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    const validJobs: Array<{ job: CronJobEntry; cron: ParsedCron }> = [];

    for (const job of context.jobs) {
      const parsed = context.parsedByJob.get(job);
      if (parsed && parsed.ok) {
        validJobs.push({ job, cron: parsed.cron });
      }
    }

    // Group collisions by exact (hour:minute, timeZone) slot to keep diagnostics concise.
    const slotMap = new Map<string, Array<{ job: CronJobEntry; cron: ParsedCron }>>();

    for (let i = 0; i < validJobs.length; i++) {
      for (let j = i + 1; j < validJobs.length; j++) {
        const a = validJobs[i]!;
        const b = validJobs[j]!;
        const tzA = a.job.timeZone ?? ((a.job.platform === 'node-cron' || a.job.platform === 'go-cron' || a.job.platform === 'spring-scheduled' || a.job.platform === 'systemd') ? context.timeZone : undefined) ?? 'UTC';
        const tzB = b.job.timeZone ?? ((b.job.platform === 'node-cron' || b.job.platform === 'go-cron' || b.job.platform === 'spring-scheduled' || b.job.platform === 'systemd') ? context.timeZone : undefined) ?? 'UTC';
        if (tzA !== tzB || sameSystemdUnit(a.job, b.job)) continue;

        const collision = jobsCanCollide(a.cron, b.cron);
        if (!collision) continue;

        const slotKey = `${tzA}@${pad2(collision.hour)}:${pad2(collision.minute)}`;
        const bucket = slotMap.get(slotKey) ?? [];
        if (!bucket.some((entry) => entry === a || sameSystemdUnit(entry.job, a.job))) bucket.push(a);
        if (!bucket.some((entry) => entry === b || sameSystemdUnit(entry.job, b.job))) bucket.push(b);
        slotMap.set(slotKey, bucket);
      }
    }

    for (const [slotKey, colliding] of slotMap.entries()) {
      if (colliding.length < 2) continue;
      const [tz, hhmm] = slotKey.split('@');
      const primary = colliding[0]!.job;
      const others = colliding
        .slice(1)
        .map((c) => `${c.job.file}:${c.job.line}`)
        .join(', ');

      diagnostics.push({
        ruleId: 'CV006',
        severity: 'warning',
        message: `Thundering herd: ${colliding.length} scheduled jobs collide at ${hhmm} ${tz} (also at ${others}).`,
        hint: 'Stagger job minutes (e.g. :05, :17, :31) to spread database, API, and CI runner load.',
        file: primary.file,
        line: primary.line,
        expression: primary.expression,
        platform: primary.platform,
        jobName: primary.jobName,
      });
    }

    return diagnostics;
  },
};

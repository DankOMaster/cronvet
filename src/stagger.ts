import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sameSystemdUnit } from './extractors/systemd.js';
import { explainCron, parseCron } from './parser.js';
import { findJobDstIssues } from './simulator.js';
import type { CronJobEntry, ParsedCron, Platform } from './types.js';

export interface StaggerSuggestion {
  file: string;
  line: number;
  platform: Platform;
  jobName?: string;
  timeZone: string;
  currentExpression: string;
  suggestedExpression: string;
  suggestedMeaning: string;
  collidingSlot: string;
  reason: string;
}

export interface StaggerSkipped {
  file: string;
  line: number;
  platform: Platform;
  expression: string;
  reason: string;
}

export interface StaggerPlan {
  timeZone: string;
  year: number;
  collisionGroupCount: number;
  suggestions: StaggerSuggestion[];
  skipped: StaggerSkipped[];
}

export interface StaggerOptions {
  /** Audit timezone used for inferred-timezone jobs and DST avoidance (default: "UTC"). */
  timeZone?: string;
  /** Calendar year used for DST safety checks (default: current UTC year). */
  year?: number;
  /** Minimum minute gap between staggered jobs when room permits (default: 7). */
  stepMinutes?: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function setsIntersect(a: number[], b: number[]): boolean {
  const setA = new Set(a);
  return b.some((v) => setA.has(v));
}

function jobsCanCollide(a: ParsedCron, b: ParsedCron): { hour: number; minute: number } | null {
  if (!setsIntersect(a.month.values, b.month.values)) return null;
  const dayOverlap =
    setsIntersect(a.dayOfMonth.values, b.dayOfMonth.values) &&
    setsIntersect(a.dayOfWeek.values, b.dayOfWeek.values);
  if (!dayOverlap) return null;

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

function effectiveStaggerTz(job: CronJobEntry, auditTz?: string): string {
  return job.timeZone ?? ((job.platform === 'node-cron' || job.platform === 'go-cron' || job.platform === 'spring-scheduled' || job.platform === 'systemd') ? auditTz : undefined) ?? 'UTC';
}

function isSimpleSingleMinute(cron: ParsedCron): boolean {
  return cron.minute.values.length === 1 && !cron.minute.isWildcard && !cron.minute.hasStep;
}

function buildExpressionWithMinute(cron: ParsedCron, newMinute: number): string {
  const tokens = cron.normalized.split(/\s+/);
  if (cron.fieldCount === 6) {
    tokens[1] = String(newMinute);
  } else {
    tokens[0] = String(newMinute);
  }
  return tokens.join(' ');
}

// Preferred off-peak minute candidates (avoids :00, :15, :30, :45 first to minimize external load spikes)
function buildCandidateMinutes(baseMinute: number, stepMinutes: number): number[] {
  const step = Math.max(1, Math.min(30, stepMinutes));
  const preferred: number[] = [];
  const seen = new Set<number>();

  // First pass: step forward from baseMinute avoiding round multiples of 15
  for (let offset = step; offset < 60; offset += step) {
    const m = (baseMinute + offset) % 60;
    if (m % 15 !== 0 && !seen.has(m)) {
      seen.add(m);
      preferred.push(m);
    }
  }
  // Second pass: remaining non-:00 minutes
  for (let offset = 1; offset < 60; offset++) {
    const m = (baseMinute + offset) % 60;
    if (m !== 0 && !seen.has(m)) {
      seen.add(m);
      preferred.push(m);
    }
  }
  // Fallback: include :00 if everything else is taken
  if (!seen.has(0)) {
    preferred.push(0);
  }
  return preferred;
}

/**
 * Analyze colliding scheduled jobs (CV006 thundering-herd groups) and propose
 * non-colliding, DST-safe staggered cron expressions.
 */
export function suggestStaggeredSchedules(
  jobs: CronJobEntry[],
  options: StaggerOptions = {},
): StaggerPlan {
  const auditTz = options.timeZone;
  const year = options.year ?? new Date().getUTCFullYear();
  const stepMinutes = options.stepMinutes ?? 7;

  const validEntries: Array<{ job: CronJobEntry; cron: ParsedCron; tz: string }> = [];
  for (const job of jobs) {
    const parsed = parseCron(job.expression);
    if (!parsed.ok) continue;
    validEntries.push({
      job,
      cron: parsed.cron,
      tz: effectiveStaggerTz(job, auditTz),
    });
  }

  // Group colliding jobs by (tz@HH:MM) slot — matching CV006 semantics
  const slotMap = new Map<string, Array<{ job: CronJobEntry; cron: ParsedCron; tz: string }>>();
  for (let i = 0; i < validEntries.length; i++) {
    for (let j = i + 1; j < validEntries.length; j++) {
      const a = validEntries[i]!;
      const b = validEntries[j]!;
      if (a.tz !== b.tz || sameSystemdUnit(a.job, b.job)) continue;

      const collision = jobsCanCollide(a.cron, b.cron);
      if (!collision) continue;

      const slotKey = `${a.tz}@${pad2(collision.hour)}:${pad2(collision.minute)}`;
      const bucket = slotMap.get(slotKey) ?? [];
      if (!bucket.some((entry) => entry === a || sameSystemdUnit(entry.job, a.job))) bucket.push(a);
      if (!bucket.some((entry) => entry === b || sameSystemdUnit(entry.job, b.job))) bucket.push(b);
      slotMap.set(slotKey, bucket);
    }
  }

  // Track occupied (tz@HH:MM) slots across all jobs so suggestions never introduce new collisions
  const occupiedSlots = new Set<string>();
  for (const entry of validEntries) {
    if (entry.cron.hour.values.length <= 24 && entry.cron.minute.values.length <= 12) {
      for (const h of entry.cron.hour.values) {
        for (const m of entry.cron.minute.values) {
          occupiedSlots.add(`${entry.tz}@${pad2(h)}:${pad2(m)}`);
        }
      }
    }
  }

  const suggestions: StaggerSuggestion[] = [];
  const skipped: StaggerSkipped[] = [];
  const reassignedJobs = new Set<CronJobEntry>();
  let collisionGroupCount = 0;

  for (const [slotKey, group] of slotMap.entries()) {
    if (group.length < 2) continue;
    collisionGroupCount++;

    const [tz, hhmm] = slotKey.split('@') as [string, string];

    // Keep the first job anchored; stagger every subsequent colliding job
    for (let idx = 1; idx < group.length; idx++) {
      const target = group[idx]!;
      if (reassignedJobs.has(target.job)) continue;

      if (!isSimpleSingleMinute(target.cron)) {
        skipped.push({
          file: target.job.file,
          line: target.job.line,
          platform: target.job.platform,
          expression: target.job.expression,
          reason: 'Schedule uses wildcard, list, range, or step in minute field; stagger manually.',
        });
        reassignedJobs.add(target.job);
        continue;
      }

      // Skip platforms whose source format isn't a raw literal 5-field cron string
      if (target.job.platform === 'celery-beat' || target.job.platform === 'go-cron' || target.job.platform === 'spring-scheduled' || target.job.platform === 'systemd') {
        skipped.push({
          file: target.job.file,
          line: target.job.line,
          platform: target.job.platform,
          expression: target.job.expression,
          reason: target.job.platform === 'spring-scheduled'
            ? 'Spring six-field annotation or macro requires a manual minute update.'
            : target.job.platform === 'go-cron'
            ? 'Go string literal may use escapes, aliases, or normalized fields; stagger manually.'
            : target.job.platform === 'systemd'
            ? 'systemd OnCalendar= syntax requires a manual minute update.'
            : 'Celery Beat crontab(...) keyword arguments require manual minute update.',
        });
        reassignedJobs.add(target.job);
        continue;
      }

      const baseMinute = target.cron.minute.values[0]!;
      const candidates = buildCandidateMinutes(baseMinute, stepMinutes);
      let chosenExpr: string | null = null;
      let chosenMinute: number | null = null;

      for (const candidateMinute of candidates) {
        // Ensure none of this job's hours collide with an already occupied slot
        const conflicts = target.cron.hour.values.some((h) =>
          occupiedSlots.has(`${tz}@${pad2(h)}:${pad2(candidateMinute)}`),
        );
        if (conflicts) continue;

        const expr = buildExpressionWithMinute(target.cron, candidateMinute);
        const reparsed = parseCron(expr);
        if (!reparsed.ok) continue;

        // Avoid DST hazards if auditing in a DST-observing zone
        const dstZone = target.job.timeZone ?? auditTz;
        if (dstZone && dstZone !== 'UTC') {
          const dstIssues = findJobDstIssues(reparsed.cron, dstZone, year, target.job.platform);
          if (dstIssues.length > 0) continue;
        }

        chosenExpr = expr;
        chosenMinute = candidateMinute;
        break;
      }

      if (chosenExpr === null || chosenMinute === null) {
        skipped.push({
          file: target.job.file,
          line: target.job.line,
          platform: target.job.platform,
          expression: target.job.expression,
          reason: `No conflict-free minute slot available within the colliding hour (${hhmm} ${tz}).`,
        });
        reassignedJobs.add(target.job);
        continue;
      }

      // Reserve the new slots so subsequent jobs in the same repo won't pick them
      for (const h of target.cron.hour.values) {
        occupiedSlots.add(`${tz}@${pad2(h)}:${pad2(chosenMinute)}`);
      }
      reassignedJobs.add(target.job);

      suggestions.push({
        file: target.job.file,
        line: target.job.line,
        platform: target.job.platform,
        ...(target.job.jobName ? { jobName: target.job.jobName } : {}),
        timeZone: tz,
        currentExpression: target.job.expression,
        suggestedExpression: chosenExpr,
        suggestedMeaning: explainCron(chosenExpr),
        collidingSlot: `${hhmm} ${tz}`,
        reason: `Collides with ${group[0]!.job.file}:${group[0]!.job.line} at ${hhmm} ${tz}; offset minute to :${pad2(chosenMinute)}.`,
      });
    }
  }

  return {
    timeZone: auditTz ?? 'UTC',
    year,
    collisionGroupCount,
    suggestions,
    skipped,
  };
}

export interface ApplyStaggerResult {
  applied: StaggerSuggestion[];
  failed: Array<{ suggestion: StaggerSuggestion; reason: string }>;
}

/**
 * Safely apply stagger suggestions in-place by replacing the exact literal expression
 * on `suggestion.line` ONLY when it appears unambiguously once on that line.
 */
export function applyStaggerPlan(
  rootDir: string,
  plan: StaggerPlan,
): ApplyStaggerResult {
  const applied: StaggerSuggestion[] = [];
  const failed: Array<{ suggestion: StaggerSuggestion; reason: string }> = [];

  // Group suggestions by file so each file is read and written cleanly once
  const byFile = new Map<string, StaggerSuggestion[]>();
  for (const s of plan.suggestions) {
    const list = byFile.get(s.file) ?? [];
    list.push(s);
    byFile.set(s.file, list);
  }

  for (const [relFile, fileSuggestions] of byFile.entries()) {
    const absPath = resolve(rootDir, relFile);
    let raw: string;
    try {
      raw = readFileSync(absPath, 'utf8');
    } catch (err) {
      for (const s of fileSuggestions) {
        failed.push({
          suggestion: s,
          reason: `Could not read file: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    let modified = false;

    for (const s of fileSuggestions) {
      const idx = s.line - 1;
      if (idx < 0 || idx >= lines.length) {
        failed.push({ suggestion: s, reason: `Line ${s.line} is out of range.` });
        continue;
      }

      const lineText = lines[idx]!;
      const firstIdx = lineText.indexOf(s.currentExpression);
      if (firstIdx === -1) {
        failed.push({
          suggestion: s,
          reason: `Expression "${s.currentExpression}" was not found verbatim on line ${s.line} (e.g. normalized AWS/multi-line syntax).`,
        });
        continue;
      }
      if (lineText.indexOf(s.currentExpression, firstIdx + 1) !== -1) {
        failed.push({
          suggestion: s,
          reason: `Expression "${s.currentExpression}" appears multiple times on line ${s.line}; skipping ambiguous edit.`,
        });
        continue;
      }

      lines[idx] =
        lineText.slice(0, firstIdx) +
        s.suggestedExpression +
        lineText.slice(firstIdx + s.currentExpression.length);
      modified = true;
      applied.push(s);
    }

    if (modified) {
      writeFileSync(absPath, lines.join(eol), 'utf8');
    }
  }

  return { applied, failed };
}

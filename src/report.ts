import { explainCron, parseCron } from './parser.js';
import {
  findJobDstIssues,
  findDstTransitions,
  formatZonedDate,
  getNextRuns,
} from './simulator.js';
import type {
  CheckResult,
  CronJobEntry,
  DstIssue,
  LintDiagnostic,
  Platform,
} from './types.js';

export interface ReportJobRow {
  id: number;
  file: string;
  line: number;
  platform: Platform;
  jobName: string;
  expression: string;
  meaning: string;
  timeZone: string;
  valid: boolean;
  /** Minute-of-day firing slots (0..1439) for the 24-hour visual timeline. */
  slots24h: number[];
  nextRun: string;
  dstIssues: DstIssue[];
  diagnostics: LintDiagnostic[];
  highestSeverity: 'error' | 'warning' | 'info' | 'ok';
}

export interface CollisionSlot {
  minuteOfDay: number;
  label: string;
  count: number;
  jobs: string[];
}

export interface ReportDstWindow {
  timeZone: string;
  kind: 'spring-forward' | 'fall-back';
  date: string;
  windowLabel: string;
  offsetDeltaLabel: string;
}

export interface ReportData {
  generatedAt: string;
  rootDir: string;
  year: number;
  auditTimeZone: string;
  filesScanned: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  dstHazardCount: number;
  jobs: ReportJobRow[];
  collisions: CollisionSlot[];
  dstWindows: ReportDstWindow[];
  diagnostics: LintDiagnostic[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatMinuteOfDay(minuteOfDay: number): string {
  const h = Math.floor(minuteOfDay / 60);
  const m = minuteOfDay % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely serialize JSON for embedding inside a `<script type="application/json">` tag
 * (prevents `</script>` breakout).
 */
function safeJsonScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

/**
 * Build structured timeline, DST, and collision data from a `CheckResult`.
 */
export function buildReportData(
  result: CheckResult,
  options: { timeZone?: string; year?: number } = {},
): ReportData {
  const year = options.year ?? new Date().getUTCFullYear();
  const auditTimeZone = options.timeZone ?? 'UTC';
  const diagByKey = new Map<string, LintDiagnostic[]>();

  for (const d of result.diagnostics) {
    const key = `${d.file}:${d.line}:${d.expression}`;
    const list = diagByKey.get(key) ?? [];
    list.push(d);
    diagByKey.set(key, list);
  }

  const slotBuckets = new Map<number, string[]>();
  const dstZones = new Set<string>();
  if (auditTimeZone.toUpperCase() !== 'UTC' && auditTimeZone.toUpperCase() !== 'ETC/UTC') {
    dstZones.add(auditTimeZone);
  }

  let dstHazardCount = 0;

  const jobs: ReportJobRow[] = result.jobs.map((job: CronJobEntry, idx: number) => {
    const parsed = parseCron(job.expression);
    const effectiveTz =
      (job.timeZoneSource === 'explicit' ||
        job.platform === 'aws-eventbridge' ||
        job.platform === 'celery-beat' ||
        job.platform === 'serverless' ||
        job.platform === 'nomad' ||
        job.platform === 'terraform') &&
      job.timeZone
        ? job.timeZone
        : auditTimeZone;

    if (effectiveTz.toUpperCase() !== 'UTC' && effectiveTz.toUpperCase() !== 'ETC/UTC') {
      dstZones.add(effectiveTz);
    }

    const key = `${job.file}:${job.line}:${job.expression}`;
    const jobDiags = diagByKey.get(key) ?? [];

    let highestSeverity: ReportJobRow['highestSeverity'] = 'ok';
    if (jobDiags.some((d) => d.severity === 'error')) highestSeverity = 'error';
    else if (jobDiags.some((d) => d.severity === 'warning')) highestSeverity = 'warning';
    else if (jobDiags.some((d) => d.severity === 'info')) highestSeverity = 'info';

    let slots24h: number[] = [];
    let nextRun = '—';
    let dstIssues: DstIssue[] = [];

    if (parsed.ok) {
      const next = getNextRuns(parsed.cron, { count: 1, timeZone: effectiveTz });
      const canFire = next.length > 0;
      nextRun = next[0] ? formatZonedDate(next[0], effectiveTz) : 'Never (unreachable date)';

      // Only plot timeline ticks & collision slots for schedules that can actually fire
      if (canFire) {
        const rawSlots: number[] = [];
        for (const h of parsed.cron.hour.values) {
          for (const m of parsed.cron.minute.values) {
            rawSlots.push(h * 60 + m);
          }
        }
        slots24h = rawSlots;

        // Record sparse/fixed schedule slots into collision heatmap
        const isTooFrequent =
          parsed.cron.hour.values.length > 6 && parsed.cron.minute.values.length > 4;
        if (!isTooFrequent) {
          const label = job.jobName
            ? `${job.jobName} (${job.file}${job.platform === 'systemd' ? '' : `:${job.line}`})`
            : `${job.file}:${job.line}`;
          for (const slot of rawSlots) {
            const arr = slotBuckets.get(slot) ?? [];
            if (job.platform !== 'systemd' || !arr.includes(label)) arr.push(label);
            slotBuckets.set(slot, arr);
          }
        }
      }

      if (effectiveTz.toUpperCase() !== 'UTC' && effectiveTz.toUpperCase() !== 'ETC/UTC') {
        dstIssues = findJobDstIssues(parsed.cron, effectiveTz, year, job.platform);
        dstHazardCount += dstIssues.length;
      }
    }

    return {
      id: idx + 1,
      file: job.file,
      line: job.line,
      platform: job.platform,
      jobName: job.jobName ?? `${job.file}:${job.line}`,
      expression: job.expression,
      meaning: explainCron(job.expression),
      timeZone: (job.platform === 'node-cron' || job.platform === 'go-cron' || job.platform === 'spring-scheduled' || job.platform === 'systemd') ? effectiveTz : job.timeZone ?? 'UTC (inferred)',
      valid: parsed.ok,
      slots24h,
      nextRun,
      dstIssues,
      diagnostics: jobDiags,
      highestSeverity,
    };
  });

  const collisions: CollisionSlot[] = [...slotBuckets.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .map(([minuteOfDay, list]) => ({
      minuteOfDay,
      label: formatMinuteOfDay(minuteOfDay),
      count: list.length,
      jobs: list,
    }));

  const dstWindows: ReportDstWindow[] = [];
  for (const tz of dstZones) {
    const transitions = findDstTransitions(tz, year);
    for (const t of transitions) {
      const first = t.affectedMinutes[0];
      const last = t.affectedMinutes[t.affectedMinutes.length - 1];
      if (!first || !last) continue;
      const delta = t.offsetAfterMinutes - t.offsetBeforeMinutes;
      dstWindows.push({
        timeZone: tz,
        kind: t.kind,
        date: `${first.year}-${pad2(first.month)}-${pad2(first.day)}`,
        windowLabel: `${pad2(first.hour)}:${pad2(first.minute)}–${pad2(last.hour)}:${pad2(last.minute)}`,
        offsetDeltaLabel: `${delta > 0 ? '+' : ''}${delta} min`,
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    rootDir: result.rootDir,
    year,
    auditTimeZone,
    filesScanned: result.filesScanned,
    errorCount: result.errorCount,
    warningCount: result.warningCount,
    infoCount: result.infoCount,
    dstHazardCount,
    jobs,
    collisions,
    dstWindows,
    diagnostics: result.diagnostics,
  };
}

/**
 * Render a self-contained, offline-capable HTML schedule timeline & DST audit report.
 * Crafted with Impeccable design principles: OKLCH tinted neutrals (no pure black/white),
 * Swiss chronometer typographic hierarchy, 8px spatial grid, hairline rules, and
 * full light/dark + keyboard accessibility support.
 */
export function generateHtmlReport(
  result: CheckResult,
  options: { timeZone?: string; year?: number } = {},
): string {
  const data = buildReportData(result, options);
  const embeddedJson = safeJsonScript(data);
  const projectLabel = escapeHtml(data.rootDir.split(/[\\/]/).filter(Boolean).pop() ?? 'repository');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>cronvet — Schedule &amp; DST Audit · ${projectLabel}</title>
  <style>
    /* Impeccable Design System: Swiss Chronometer Audit Sheet
       - Strict OKLCH palette (zero #000 or #fff; warm stone/slate tinted neutrals)
       - 8px spatial grid, hairline 1px structure, tabular numerals, zero card-in-card nesting */
    :root {
      color-scheme: light dark;

      /* Light theme (Warm Archival Stone) */
      --bg-canvas: oklch(0.975 0.006 80);
      --bg-surface: oklch(0.992 0.004 80);
      --bg-subtle: oklch(0.948 0.008 78);
      --bg-hover: oklch(0.925 0.012 76);

      --ink-primary: oklch(0.205 0.014 65);
      --ink-secondary: oklch(0.43 0.014 68);
      --ink-muted: oklch(0.55 0.012 70);

      --rule-hairline: oklch(0.875 0.010 76);
      --rule-strong: oklch(0.76 0.014 72);

      --accent: oklch(0.57 0.155 52);
      --accent-soft: oklch(0.94 0.045 62);
      --accent-ink: oklch(0.36 0.11 48);

      --sev-error: oklch(0.52 0.19 25);
      --sev-error-bg: oklch(0.945 0.045 25);
      --sev-warn: oklch(0.56 0.145 72);
      --sev-warn-bg: oklch(0.95 0.055 82);
      --sev-info: oklch(0.49 0.115 228);
      --sev-info-bg: oklch(0.945 0.035 228);
      --sev-ok: oklch(0.49 0.115 160);
      --sev-ok-bg: oklch(0.945 0.038 160);

      --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --font-mono: "JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

      --space-1: 8px;
      --space-2: 16px;
      --space-3: 24px;
      --space-4: 32px;
      --space-6: 48px;
      --radius-sm: 4px;
      --radius-md: 6px;
    }

    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg-canvas: oklch(0.165 0.010 250);
        --bg-surface: oklch(0.20 0.012 250);
        --bg-subtle: oklch(0.24 0.014 250);
        --bg-hover: oklch(0.275 0.016 250);

        --ink-primary: oklch(0.935 0.008 82);
        --ink-secondary: oklch(0.75 0.010 80);
        --ink-muted: oklch(0.60 0.010 250);

        --rule-hairline: oklch(0.29 0.014 250);
        --rule-strong: oklch(0.40 0.016 250);

        --accent: oklch(0.76 0.145 66);
        --accent-soft: oklch(0.28 0.055 62);
        --accent-ink: oklch(0.90 0.08 72);

        --sev-error: oklch(0.72 0.165 25);
        --sev-error-bg: oklch(0.26 0.065 25);
        --sev-warn: oklch(0.79 0.135 80);
        --sev-warn-bg: oklch(0.27 0.055 78);
        --sev-info: oklch(0.74 0.11 228);
        --sev-info-bg: oklch(0.25 0.048 228);
        --sev-ok: oklch(0.73 0.115 162);
        --sev-ok-bg: oklch(0.25 0.048 162);
      }
    }

    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg-canvas: oklch(0.165 0.010 250);
      --bg-surface: oklch(0.20 0.012 250);
      --bg-subtle: oklch(0.24 0.014 250);
      --bg-hover: oklch(0.275 0.016 250);
      --ink-primary: oklch(0.935 0.008 82);
      --ink-secondary: oklch(0.75 0.010 80);
      --ink-muted: oklch(0.60 0.010 250);
      --rule-hairline: oklch(0.29 0.014 250);
      --rule-strong: oklch(0.40 0.016 250);
      --accent: oklch(0.76 0.145 66);
      --accent-soft: oklch(0.28 0.055 62);
      --accent-ink: oklch(0.90 0.08 72);
      --sev-error: oklch(0.72 0.165 25);
      --sev-error-bg: oklch(0.26 0.065 25);
      --sev-warn: oklch(0.79 0.135 80);
      --sev-warn-bg: oklch(0.27 0.055 78);
      --sev-info: oklch(0.74 0.11 228);
      --sev-info-bg: oklch(0.25 0.048 228);
      --sev-ok: oklch(0.73 0.115 162);
      --sev-ok-bg: oklch(0.25 0.048 162);
    }

    *, *::before, *::after { box-sizing: border-box; }

    body {
      margin: 0;
      background: var(--bg-canvas);
      color: var(--ink-primary);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    .shell {
      max-width: 1200px;
      margin: 0 auto;
      padding: var(--space-4) var(--space-3) var(--space-6);
    }

    /* Top Masthead */
    .masthead {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: var(--space-2);
      padding-bottom: var(--space-3);
      border-bottom: 1px solid var(--rule-strong);
    }

    .brand-eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 6px;
    }

    .brand-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--accent);
      display: inline-block;
    }

    h1 {
      margin: 0;
      font-size: clamp(22px, 3vw, 28px);
      font-weight: 650;
      letter-spacing: -0.025em;
      line-height: 1.2;
    }

    .meta-row {
      margin-top: 6px;
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      color: var(--ink-secondary);
      font-family: var(--font-mono);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }

    .theme-btn {
      appearance: none;
      background: var(--bg-surface);
      color: var(--ink-primary);
      border: 1px solid var(--rule-hairline);
      border-radius: var(--radius-sm);
      padding: 6px 12px;
      font-family: var(--font-mono);
      font-size: 12px;
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease;
    }

    .theme-btn:hover { background: var(--bg-hover); border-color: var(--rule-strong); }
    .theme-btn:focus-visible, .filter-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    /* Telemetry Strip — flat hairline ledger, no boxed cards */
    .telemetry {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      border-bottom: 1px solid var(--rule-hairline);
    }

    .metric {
      padding: var(--space-2) var(--space-2) var(--space-2) 0;
    }

    .metric + .metric {
      padding-left: var(--space-2);
      border-left: 1px solid var(--rule-hairline);
    }

    .metric-label {
      font-family: var(--font-mono);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--ink-muted);
    }

    .metric-val {
      margin-top: 4px;
      font-family: var(--font-mono);
      font-size: 28px;
      font-weight: 600;
      line-height: 1.1;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.02em;
    }

    .val-error { color: var(--sev-error); }
    .val-warn { color: var(--sev-warn); }
    .val-ok { color: var(--sev-ok); }

    /* Sections */
    section {
      margin-top: var(--space-4);
    }

    .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
      margin-bottom: var(--space-2);
    }

    h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.01em;
    }

    .section-sub {
      color: var(--ink-secondary);
      font-size: 13px;
      margin: 2px 0 0;
    }

    /* Filters */
    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .filter-btn {
      appearance: none;
      background: transparent;
      color: var(--ink-secondary);
      border: 1px solid var(--rule-hairline);
      border-radius: var(--radius-sm);
      padding: 4px 10px;
      font-family: var(--font-mono);
      font-size: 12px;
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
    }

    .filter-btn:hover { background: var(--bg-subtle); color: var(--ink-primary); }
    .filter-btn[aria-pressed="true"] {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent-ink);
      font-weight: 600;
    }

    /* 24-Hour Chronometer Timeline */
    .timeline-wrap {
      background: var(--bg-surface);
      border: 1px solid var(--rule-hairline);
      border-radius: var(--radius-md);
      overflow-x: auto;
    }

    .timeline-inner {
      min-width: 760px;
    }

    .timeline-ruler {
      display: grid;
      grid-template-columns: 240px 1fr;
      border-bottom: 1px solid var(--rule-hairline);
      background: var(--bg-subtle);
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--ink-muted);
      font-variant-numeric: tabular-nums;
    }

    .ruler-label {
      padding: 8px 12px;
      border-right: 1px solid var(--rule-hairline);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .ruler-hours {
      position: relative;
      height: 30px;
    }

    .hour-mark {
      position: absolute;
      top: 0;
      bottom: 0;
      border-left: 1px solid var(--rule-hairline);
      padding: 7px 0 0 4px;
      pointer-events: none;
    }

    .density-row {
      display: grid;
      grid-template-columns: 240px 1fr;
      border-bottom: 1px solid var(--rule-strong);
      background: var(--bg-surface);
    }

    .density-track {
      position: relative;
      height: 34px;
    }

    .density-bar {
      position: absolute;
      bottom: 0;
      width: 4px;
      min-height: 6px;
      background: var(--sev-warn);
      border-radius: 2px 2px 0 0;
      transform: translateX(-50%);
    }

    .lane-row {
      display: grid;
      grid-template-columns: 240px 1fr;
      border-bottom: 1px solid var(--rule-hairline);
      align-items: center;
      transition: background 100ms ease;
    }

    .lane-row:last-child { border-bottom: none; }
    .lane-row:hover { background: var(--bg-subtle); }

    .lane-meta {
      padding: 10px 12px;
      border-right: 1px solid var(--rule-hairline);
      overflow: hidden;
    }

    .lane-title {
      font-weight: 600;
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .lane-expr {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--ink-secondary);
      margin-top: 3px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .expr-code {
      white-space: nowrap;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .lane-track {
      position: relative;
      height: 44px;
      background-image: repeating-linear-gradient(
        to right,
        transparent,
        transparent calc(100% / 24 - 1px),
        color-mix(in oklch, var(--rule-hairline) 55%, transparent) calc(100% / 24)
      );
    }

    .tick {
      position: absolute;
      top: 50%;
      width: 6px;
      height: 18px;
      border-radius: 2px;
      transform: translate(-50%, -50%);
      background: var(--accent);
      cursor: default;
    }

    .tick.sev-error { background: var(--sev-error); }
    .tick.sev-warning { background: var(--sev-warn); }
    .tick.sev-ok { background: var(--sev-ok); }
    .tick.frequent { width: 3px; height: 12px; opacity: 0.72; }

    .inspector-bar {
      padding: 8px 12px;
      border-top: 1px solid var(--rule-hairline);
      background: var(--bg-subtle);
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--ink-secondary);
      min-height: 36px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    /* Tables */
    .table-wrap {
      background: var(--bg-surface);
      border: 1px solid var(--rule-hairline);
      border-radius: var(--radius-md);
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      text-align: left;
      font-size: 13px;
    }

    th {
      background: var(--bg-subtle);
      color: var(--ink-muted);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 10px 12px;
      border-bottom: 1px solid var(--rule-hairline);
      white-space: nowrap;
    }

    td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--rule-hairline);
      vertical-align: top;
    }

    tr:last-child td { border-bottom: none; }

    .mono {
      font-family: var(--font-mono);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      white-space: nowrap;
    }

    .badge-error { background: var(--sev-error-bg); color: var(--sev-error); }
    .badge-warning { background: var(--sev-warn-bg); color: var(--sev-warn); }
    .badge-info { background: var(--sev-info-bg); color: var(--sev-info); }
    .badge-ok { background: var(--sev-ok-bg); color: var(--sev-ok); }
    .badge-platform {
      background: var(--bg-subtle);
      color: var(--ink-secondary);
      border: 1px solid var(--rule-hairline);
      text-transform: none;
      font-weight: 500;
    }

    .hint-text {
      margin-top: 4px;
      font-size: 12px;
      color: var(--ink-secondary);
    }

    .empty-state {
      padding: var(--space-3);
      color: var(--ink-secondary);
      text-align: center;
      font-family: var(--font-mono);
      font-size: 12px;
    }

    footer {
      margin-top: var(--space-6);
      padding-top: var(--space-2);
      border-top: 1px solid var(--rule-hairline);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      color: var(--ink-muted);
      font-family: var(--font-mono);
      font-size: 11px;
    }

    @media (max-width: 640px) {
      .metric + .metric { border-left: none; padding-left: 0; border-top: 1px solid var(--rule-hairline); }
    }
  </style>
</head>
<body>
  <div class="shell">
    <header class="masthead">
      <div>
        <div class="brand-eyebrow"><span class="brand-dot" aria-hidden="true"></span>cronvet · schedule audit</div>
        <h1>${projectLabel}</h1>
        <div class="meta-row">
          <span>Files scanned: <strong>${data.filesScanned}</strong></span>
          <span>Audit TZ: <strong>${escapeHtml(data.auditTimeZone)}</strong></span>
          <span>DST Year: <strong>${data.year}</strong></span>
          <span>Generated: <strong>${escapeHtml(data.generatedAt.slice(0, 19).replace('T', ' '))} UTC</strong></span>
        </div>
      </div>
      <button type="button" class="theme-btn" id="themeToggle" aria-label="Toggle color theme">Theme: Auto</button>
    </header>

    <section aria-label="Summary metrics" class="telemetry">
      <div class="metric">
        <div class="metric-label">Schedules</div>
        <div class="metric-val">${data.jobs.length}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Errors</div>
        <div class="metric-val ${data.errorCount > 0 ? 'val-error' : 'val-ok'}">${data.errorCount}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Warnings</div>
        <div class="metric-val ${data.warningCount > 0 ? 'val-warn' : 'val-ok'}">${data.warningCount}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Collision Slots</div>
        <div class="metric-val ${data.collisions.length > 0 ? 'val-warn' : 'val-ok'}">${data.collisions.length}</div>
      </div>
      <div class="metric">
        <div class="metric-label">DST Hazards (${data.year})</div>
        <div class="metric-val ${data.dstHazardCount > 0 ? 'val-warn' : 'val-ok'}">${data.dstHazardCount}</div>
      </div>
    </section>

    <main>
      <section aria-labelledby="timeline-heading">
        <div class="section-head">
          <div>
            <h2 id="timeline-heading">24-Hour Firing &amp; Collision Timeline</h2>
            <p class="section-sub">Hover or focus any tick to inspect schedule timing. Amber bars above indicate thundering-herd collisions.</p>
          </div>
          <nav class="filter-bar" id="platformFilters" aria-label="Filter schedules by platform"></nav>
        </div>

        <div class="timeline-wrap">
          <div class="timeline-inner">
            <div class="timeline-ruler">
              <div class="ruler-label">Schedule / Platform</div>
              <div class="ruler-hours" id="rulerHours"></div>
            </div>
            <div class="density-row">
              <div class="ruler-label">Collision Density</div>
              <div class="density-track" id="densityTrack"></div>
            </div>
            <div id="timelineLanes"></div>
          </div>
          <div class="inspector-bar" id="inspectorBar" role="status" aria-live="polite">
            <span>Inspect a firing tick on the timeline to see exact slot details.</span>
          </div>
        </div>
      </section>

      <section aria-labelledby="diagnostics-heading">
        <div class="section-head">
          <div>
            <h2 id="diagnostics-heading">Lint Diagnostics (${data.diagnostics.length})</h2>
            <p class="section-sub">Actionable syntax, calendar, DST, platform-limit, and collision findings.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Severity</th>
                <th>Rule</th>
                <th>Location</th>
                <th>Expression</th>
                <th>Details &amp; Fix</th>
              </tr>
            </thead>
            <tbody id="diagnosticsBody"></tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="dst-heading">
        <div class="section-head">
          <div>
            <h2 id="dst-heading">DST Transition Windows (${data.year})</h2>
            <p class="section-sub">Exact spring-forward skip gaps and fall-back overlap windows simulated via IANA timezone data.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Timezone</th>
                <th>Transition</th>
                <th>Date</th>
                <th>Affected Wall Window</th>
                <th>Offset Shift</th>
              </tr>
            </thead>
            <tbody id="dstBody"></tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="inventory-heading">
        <div class="section-head">
          <div>
            <h2 id="inventory-heading">Schedule Inventory (${data.jobs.length})</h2>
            <p class="section-sub">Every discovered cron job across your repository with human meaning and next simulated run.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Platform</th>
                <th>Location</th>
                <th>Expression</th>
                <th>Meaning</th>
                <th>Next Run</th>
              </tr>
            </thead>
            <tbody id="inventoryBody"></tbody>
          </table>
        </div>
      </section>
    </main>

    <footer>
      <span>Generated by cronvet · zero-dependency cron linter &amp; DST simulator</span>
      <span>MIT Open Source</span>
    </footer>
  </div>

  <script id="cronvet-data" type="application/json">${embeddedJson}</script>
  <script>
    (function () {
      const data = JSON.parse(document.getElementById('cronvet-data').textContent);

      // Theme toggle (Auto -> Dark -> Light)
      const root = document.documentElement;
      const themeBtn = document.getElementById('themeToggle');
      const modes = ['auto', 'dark', 'light'];
      let modeIdx = modes.indexOf(localStorage.getItem('cronvet-theme') || 'auto');
      if (modeIdx < 0) modeIdx = 0;

      function applyTheme() {
        const mode = modes[modeIdx];
        if (mode === 'auto') {
          root.removeAttribute('data-theme');
        } else {
          root.setAttribute('data-theme', mode);
        }
        themeBtn.textContent = 'Theme: ' + mode.charAt(0).toUpperCase() + mode.slice(1);
        localStorage.setItem('cronvet-theme', mode);
      }
      themeBtn.addEventListener('click', () => {
        modeIdx = (modeIdx + 1) % modes.length;
        applyTheme();
      });
      applyTheme();

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
      }

      // Build 24-hour ruler marks every 2 hours
      const rulerHours = document.getElementById('rulerHours');
      for (let h = 0; h < 24; h += 2) {
        const mark = el('div', 'hour-mark', String(h).padStart(2, '0') + ':00');
        mark.style.left = ((h / 24) * 100) + '%';
        rulerHours.appendChild(mark);
      }

      // Build collision density bar track
      const densityTrack = document.getElementById('densityTrack');
      const inspectorBar = document.getElementById('inspectorBar');
      const maxCollision = Math.max(2, ...data.collisions.map((c) => c.count));

      if (data.collisions.length === 0) {
        const cleanNote = el('div', '', 'No multi-job collision spikes detected');
        cleanNote.style.cssText = 'padding:8px 12px;font-family:var(--font-mono);font-size:11px;color:var(--ink-muted);';
        densityTrack.appendChild(cleanNote);
      } else {
        for (const col of data.collisions) {
          const bar = el('div', 'density-bar');
          bar.style.left = ((col.minuteOfDay / 1440) * 100) + '%';
          bar.style.height = Math.max(8, Math.round((col.count / maxCollision) * 30)) + 'px';
          bar.title = col.label + ' — ' + col.count + ' colliding jobs: ' + col.jobs.join(', ');
          bar.addEventListener('mouseenter', () => {
            inspectorBar.textContent = 'COLLISION at ' + col.label + ' (' + col.count + ' jobs): ' + col.jobs.join(' · ');
          });
          densityTrack.appendChild(bar);
        }
      }

      // Platform filter controls
      const platforms = ['all', ...Array.from(new Set(data.jobs.map((j) => j.platform)))];
      let activePlatform = 'all';
      const filterNav = document.getElementById('platformFilters');

      function renderFilters() {
        filterNav.innerHTML = '';
        for (const p of platforms) {
          const btn = el('button', 'filter-btn', p === 'all' ? 'All (' + data.jobs.length + ')' : p);
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(activePlatform === p));
          btn.addEventListener('click', () => {
            activePlatform = p;
            renderFilters();
            renderLanes();
          });
          filterNav.appendChild(btn);
        }
      }

      // Render 24h job swimlanes
      const lanesContainer = document.getElementById('timelineLanes');
      function renderLanes() {
        lanesContainer.innerHTML = '';
        const visible = activePlatform === 'all'
          ? data.jobs
          : data.jobs.filter((j) => j.platform === activePlatform);

        if (visible.length === 0) {
          lanesContainer.appendChild(el('div', 'empty-state', 'No schedules match this filter.'));
          return;
        }

        for (const job of visible) {
          const row = el('div', 'lane-row');
          const meta = el('div', 'lane-meta');
          meta.appendChild(el('div', 'lane-title', job.jobName));
          const exprLine = el('div', 'lane-expr');
          exprLine.appendChild(el('span', 'expr-code', job.expression));
          exprLine.appendChild(el('span', 'badge badge-platform', job.platform));
          meta.appendChild(exprLine);

          const track = el('div', 'lane-track');
          const slots = job.slots24h;
          const isFrequent = slots.length > 48;
          // Downsample visual ticks smoothly if a job runs every minute (1440 ticks)
          const stride = slots.length > 96 ? Math.ceil(slots.length / 96) : 1;

          for (let i = 0; i < slots.length; i += stride) {
            const m = slots[i];
            const hhmm = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
            const tick = el('div', 'tick sev-' + job.highestSeverity + (isFrequent ? ' frequent' : ''));
            tick.style.left = ((m / 1440) * 100) + '%';
            tick.tabIndex = 0;
            tick.setAttribute('aria-label', job.jobName + ' fires at ' + hhmm);
            const showInfo = () => {
              inspectorBar.textContent =
                job.file + ':' + job.line + ' [' + job.expression + '] · ' + hhmm + ' — ' + job.meaning;
            };
            tick.addEventListener('mouseenter', showInfo);
            tick.addEventListener('focus', showInfo);
            track.appendChild(tick);
          }

          row.appendChild(meta);
          row.appendChild(track);
          lanesContainer.appendChild(row);
        }
      }

      renderFilters();
      renderLanes();

      // Diagnostics table
      const diagBody = document.getElementById('diagnosticsBody');
      if (data.diagnostics.length === 0) {
        const tr = document.createElement('tr');
        const td = el('td', 'empty-state', 'All checks passed — zero issues found.');
        td.colSpan = 5;
        tr.appendChild(td);
        diagBody.appendChild(tr);
      } else {
        for (const d of data.diagnostics) {
          const tr = document.createElement('tr');
          const tdSev = document.createElement('td');
          tdSev.appendChild(el('span', 'badge badge-' + d.severity, d.severity));
          tr.appendChild(tdSev);
          tr.appendChild(el('td', 'mono', d.ruleId));
          tr.appendChild(el('td', 'mono', d.file + ':' + d.line));
          tr.appendChild(el('td', 'mono', d.expression));
          const tdMsg = document.createElement('td');
          tdMsg.appendChild(el('div', '', d.message));
          if (d.hint) tdMsg.appendChild(el('div', 'hint-text', 'Hint: ' + d.hint));
          tr.appendChild(tdMsg);
          diagBody.appendChild(tr);
        }
      }

      // DST windows table
      const dstBody = document.getElementById('dstBody');
      if (data.dstWindows.length === 0) {
        const tr = document.createElement('tr');
        const td = el('td', 'empty-state', 'No DST-observing timezones audited (pass --tz America/New_York or set Kubernetes spec.timeZone).');
        td.colSpan = 5;
        tr.appendChild(td);
        dstBody.appendChild(tr);
      } else {
        for (const w of data.dstWindows) {
          const tr = document.createElement('tr');
          tr.appendChild(el('td', 'mono', w.timeZone));
          const tdKind = document.createElement('td');
          tdKind.appendChild(
            el('span', 'badge ' + (w.kind === 'spring-forward' ? 'badge-warning' : 'badge-info'), w.kind)
          );
          tr.appendChild(tdKind);
          tr.appendChild(el('td', 'mono', w.date));
          tr.appendChild(el('td', 'mono', w.windowLabel));
          tr.appendChild(el('td', 'mono', w.offsetDeltaLabel));
          dstBody.appendChild(tr);
        }
      }

      // Inventory table
      const invBody = document.getElementById('inventoryBody');
      if (data.jobs.length === 0) {
        const tr = document.createElement('tr');
        const td = el('td', 'empty-state', 'No cron schedules discovered in this directory.');
        td.colSpan = 6;
        tr.appendChild(td);
        invBody.appendChild(tr);
      } else {
        for (const job of data.jobs) {
          const tr = document.createElement('tr');
          const tdStatus = document.createElement('td');
          tdStatus.appendChild(el('span', 'badge badge-' + job.highestSeverity, job.highestSeverity));
          tr.appendChild(tdStatus);
          const tdPlat = document.createElement('td');
          tdPlat.appendChild(el('span', 'badge badge-platform', job.platform));
          tr.appendChild(tdPlat);
          tr.appendChild(el('td', 'mono', job.file + ':' + job.line));
          tr.appendChild(el('td', 'mono', job.expression));
          tr.appendChild(el('td', '', job.meaning));
          tr.appendChild(el('td', 'mono', job.nextRun));
          invBody.appendChild(tr);
        }
      }
    })();
  </script>
</body>
</html>
`;
}

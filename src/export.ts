import { createHash } from 'node:crypto';
import { parseCron } from './parser.js';
import type { CronJobEntry } from './types.js';
import { analyzeWindow, resolveJobTimeZone } from './window.js';

export type ExportFormat = 'ics' | 'csv' | 'mermaid';

export const VALID_EXPORT_FORMATS: readonly ExportFormat[] = ['ics', 'csv', 'mermaid'];

export interface ExportSchedulesOptions {
  format: ExportFormat;
  /** Start instant of the exported schedule range (default: now). */
  from?: Date;
  /** Number of days to export for `ics` and `csv` (default: 7). */
  days?: number;
  /** Display & fallback IANA timezone (default: "UTC"). */
  timeZone?: string;
  /** Maximum events generated per job (default: 200). */
  maxEventsPerJob?: number;
}

export interface ExportSchedulesResult {
  format: ExportFormat;
  content: string;
  jobCount: number;
  eventCount: number;
  /** True if the per-job limit omitted any firings. */
  truncated: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatIcsUtc(date: Date): string {
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function sanitizeMermaidLabel(text: string): string {
  return text.replace(/[:;\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Export scheduled jobs to RFC 5545 iCalendar (`.ics`), CSV, or a 24-hour Mermaid Gantt chart.
 */
export function exportSchedules(
  jobs: CronJobEntry[],
  options: ExportSchedulesOptions,
): ExportSchedulesResult {
  const from = options.from ?? new Date();
  const days = Math.max(1, Math.min(365, options.days ?? 7));
  const timeZone = options.timeZone ?? 'UTC';
  const maxEventsPerJob = options.maxEventsPerJob ?? 200;
  const end = new Date(from.getTime() + days * 86_400_000);

  if (options.format === 'mermaid') {
    const lines: string[] = [];
    lines.push('gantt');
    lines.push(`    title Scheduled Jobs (24h Overview — ${sanitizeMermaidLabel(timeZone)})`);
    lines.push('    dateFormat HH:mm');
    lines.push('    axisFormat %H:%M');

    const byPlatform = new Map<string, CronJobEntry[]>();
    for (const job of jobs) {
      const parsed = parseCron(job.expression);
      if (!parsed.ok) continue;
      const list = byPlatform.get(job.platform) ?? [];
      list.push(job);
      byPlatform.set(job.platform, list);
    }

    let eventCount = 0;
    for (const [platform, platformJobs] of [...byPlatform.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`    section ${sanitizeMermaidLabel(platform)}`);
      for (const job of platformJobs) {
        const parsed = parseCron(job.expression);
        if (!parsed.ok) continue;
        const label = sanitizeMermaidLabel(
          job.jobName ? `${job.jobName} (${job.expression})` : `${job.file}:${job.line} (${job.expression})`,
        );
        const tz = resolveJobTimeZone(job, timeZone);

        // Plot up to 6 representative daily firing slots on the 24h clock
        const slots: string[] = [];
        for (const h of parsed.cron.hour.values) {
          for (const m of parsed.cron.minute.values) {
            slots.push(`${pad2(h)}:${pad2(m)}`);
            if (slots.length >= 6) break;
          }
          if (slots.length >= 6) break;
        }
        if (slots.length === 0) continue;

        const firstSlot = slots[0]!;
        const multiNote = slots.length > 1 ? ` (+${slots.length - 1} slots)` : '';
        lines.push(`    ${label} [${tz}]${multiNote} : ${firstSlot}, 15m`);
        eventCount++;
      }
    }

    return {
      format: 'mermaid',
      content: `${lines.join('\n')}\n`,
      jobCount: jobs.length,
      eventCount,
      truncated: false,
    };
  }

  const analysis = analyzeWindow(jobs, {
    start: from,
    end,
    timeZone,
    maxRunsPerJob: maxEventsPerJob,
  });

  if (options.format === 'csv') {
    const header = 'timestamp_utc,display_time,job_local_time,job_timezone,platform,file,line,job_name,expression,meaning';
    const rows = analysis.firings.map((f) =>
      [
        f.utcIso,
        f.displayTime,
        f.zonedTime,
        f.jobTimeZone,
        f.platform,
        f.file,
        String(f.line),
        f.jobName ?? '',
        f.expression,
        f.meaning,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    return {
      format: 'csv',
      content: `${[header, ...rows].join('\n')}\n`,
      jobCount: jobs.length,
      eventCount: analysis.firings.length,
      truncated: analysis.truncated,
    };
  }

  // RFC 5545 iCalendar (.ics)
  const dtStamp = formatIcsUtc(from);
  const icsLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//cronvet//Schedule Export//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:cronvet Schedules (${escapeIcsText(timeZone)})`,
  ];

  for (const f of analysis.firings) {
    const startDate = new Date(f.utcIso);
    const endDate = new Date(startDate.getTime() + 60_000);
    const uidHash = createHash('sha256')
      .update(`${f.file}:${f.line}:${f.expression}:${f.utcIso}`)
      .digest('hex')
      .slice(0, 16);
    const title = f.jobName
      ? `[${f.platform}] ${f.jobName}`
      : `[${f.platform}] ${f.file}:${f.line}`;
    const desc = [
      `Expression: ${f.expression}`,
      `Meaning: ${f.meaning}`,
      `Location: ${f.file}:${f.line}`,
      `Job Timezone: ${f.jobTimeZone}`,
      `Local Time: ${f.zonedTime}`,
    ].join('\n');

    icsLines.push('BEGIN:VEVENT');
    icsLines.push(`UID:${uidHash}@cronvet`);
    icsLines.push(`DTSTAMP:${dtStamp}`);
    icsLines.push(`DTSTART:${formatIcsUtc(startDate)}`);
    icsLines.push(`DTEND:${formatIcsUtc(endDate)}`);
    icsLines.push(`SUMMARY:${escapeIcsText(title)}`);
    icsLines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
    icsLines.push(`CATEGORIES:${escapeIcsText(f.platform)}`);
    icsLines.push('END:VEVENT');
  }

  icsLines.push('END:VCALENDAR');

  return {
    format: 'ics',
    content: `${icsLines.join('\r\n')}\r\n`,
    jobCount: jobs.length,
    eventCount: analysis.firings.length,
    truncated: analysis.truncated,
  };
}

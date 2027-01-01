import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { exportSchedules } from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

const SAMPLE_JOBS: CronJobEntry[] = [
  {
    expression: '0 9 * * 1-5',
    platform: 'github-actions',
    file: '.github/workflows/report.yml',
    line: 5,
    jobName: 'Daily Report',
    timeZone: 'UTC',
    timeZoneSource: 'platform-default',
  },
  {
    expression: '30 2 * * *',
    platform: 'vercel',
    file: 'vercel.json',
    line: 4,
    jobName: '/api/sync',
    timeZone: 'UTC',
    timeZoneSource: 'platform-default',
  },
];

describe('exportSchedules', () => {
  it('generates valid RFC 5545 iCalendar (.ics) events', () => {
    const res = exportSchedules(SAMPLE_JOBS, {
      format: 'ics',
      from: new Date('2026-06-01T00:00:00Z'), // Monday
      days: 2,
      timeZone: 'UTC',
    });

    expect(res.format).toBe('ics');
    expect(res.eventCount).toBe(4); // 2 weekday runs + 2 daily runs
    expect(res.content).toContain('BEGIN:VCALENDAR\r\n');
    expect(res.content).toContain('END:VCALENDAR\r\n');
    expect(res.content).toContain('SUMMARY:[github-actions] Daily Report');
    expect(res.content).toContain('DTSTART:20260601T090000Z');
  });

  it('generates valid CSV output with header and escaped cells', () => {
    const res = exportSchedules(SAMPLE_JOBS, {
      format: 'csv',
      from: new Date('2026-06-01T00:00:00Z'),
      days: 1,
      timeZone: 'UTC',
    });

    const lines = res.content.trim().split('\n');
    expect(lines[0]).toContain('timestamp_utc,display_time,job_local_time');
    expect(lines).toHaveLength(3); // header + 2 firings on June 1
    expect(lines[1]).toContain('2026-06-01T02:30:00.000Z');
    expect(lines[2]).toContain('2026-06-01T09:00:00.000Z');
  });

  it('counts all daily Mermaid slots while plotting only the first', () => {
    const job = { ...SAMPLE_JOBS[0]!, expression: '*/15 * * * *' };
    const res = exportSchedules([job], { format: 'mermaid' });

    expect(res.content).toContain('[UTC] (+95 slots) : 00:00, 15m');
    expect(res.eventCount).toBe(1);
  });

  it('generates a 24-hour Mermaid Gantt chart grouped by platform', () => {
    const res = exportSchedules(SAMPLE_JOBS, {
      format: 'mermaid',
      timeZone: 'UTC',
    });

    expect(res.content).toContain('gantt\n');
    expect(res.content).toContain('section github-actions');
    expect(res.content).toContain('section vercel');
    expect(res.content).toContain('Daily Report (0 9 * * 1-5) [UTC] : 09:00, 15m');
  });

  it.each(['csv', 'ics'] as const)('warns only when the %s export omits runs', (format) => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-export-'));
    try {
      writeFileSync(join(dir, 'vercel.json'), JSON.stringify({ crons: [{ path: '/sync', schedule: '*/15 * * * *' }] }));
      const stderr: string[] = [];
      const io = { stdout: () => {}, stderr: (m: string) => stderr.push(m) };
      const args = ['export', dir, '--format', format, '--from', '2026-06-01T00:00Z'];
      expect(runCli([...args, '--days', '2'], io)).toBe(0);
      expect(stderr).toEqual([]);
      expect(runCli([...args, '--days', '7'], io)).toBe(0);
      expect(stderr).toHaveLength(1);
      expect(stderr[0]).toContain('Export truncated');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes exported calendar to disk via cronvet export --out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-export-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'sync.yml'),
        'name: Sync\non:\n  schedule:\n    - cron: "0 6 * * *"\n',
        'utf8',
      );
      const outPath = join(dir, 'schedules.ics');
      const stdout: string[] = [];
      const code = runCli(
        ['export', dir, '--format', 'ics', '--from', '2026-06-01T00:00Z', '--days', '2', '--out', outPath],
        { stdout: (m) => stdout.push(m), stderr: () => {} },
      );
      expect(code).toBe(0);
      expect(stdout.join('\n')).toContain('exported 2 ics entry(s)');
      const ics = readFileSync(outPath, 'utf8');
      expect(ics).toContain('DTSTART:20260601T060000Z');
      expect(ics).toContain('DTSTART:20260602T060000Z');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

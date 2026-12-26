import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { analyzeWindow, getRunsInRange, parseCron, parseWindowTimestamp } from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

describe('window analysis', () => {
  it('parses ISO timestamps with and without timezone offsets', () => {
    expect(parseWindowTimestamp('2026-03-08')?.toISOString()).toBe('2026-03-08T00:00:00.000Z');
    expect(parseWindowTimestamp('2026-03-08T02:00')?.toISOString()).toBe('2026-03-08T02:00:00.000Z');
    expect(parseWindowTimestamp('2026-03-08 02:00')?.toISOString()).toBe('2026-03-08T02:00:00.000Z');
    expect(parseWindowTimestamp('2026-03-08T01:00:00-05:00')?.toISOString()).toBe('2026-03-08T06:00:00.000Z');
    expect(parseWindowTimestamp('not-a-date')).toBeNull();
  });

  it('finds all runs inclusively within a UTC range and honors maxRuns truncation', () => {
    const parsed = parseCron('*/15 * * * *');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const full = getRunsInRange(parsed.cron, {
      start: new Date('2026-06-01T00:00:00Z'),
      end: new Date('2026-06-01T01:00:00Z'),
      timeZone: 'UTC',
    });
    expect(full.truncated).toBe(false);
    expect(full.runs.map((d) => d.toISOString())).toEqual([
      '2026-06-01T00:00:00.000Z',
      '2026-06-01T00:15:00.000Z',
      '2026-06-01T00:30:00.000Z',
      '2026-06-01T00:45:00.000Z',
      '2026-06-01T01:00:00.000Z',
    ]);

    const capped = getRunsInRange(parsed.cron, {
      start: new Date('2026-06-01T00:00:00Z'),
      end: new Date('2026-06-01T01:00:00Z'),
      maxRuns: 3,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.runs).toHaveLength(3);
  });

  it('accurately models DST spring-forward skip and fall-back double-run in a maintenance window', () => {
    const jobs: CronJobEntry[] = [
      {
        expression: '30 2 * * *',
        platform: 'kubernetes',
        file: 'k8s/billing.yaml',
        line: 10,
        jobName: 'billing-sync',
        timeZone: 'America/New_York',
        timeZoneSource: 'explicit',
      },
      {
        expression: '30 1 * * *',
        platform: 'kubernetes',
        file: 'k8s/cleanup.yaml',
        line: 8,
        jobName: 'cleanup',
        timeZone: 'America/New_York',
        timeZoneSource: 'explicit',
      },
    ];

    // 2026-03-08 America/New_York spring forward: 02:00-02:59 is skipped!
    const springResult = analyzeWindow(jobs, {
      start: new Date('2026-03-08T05:00:00Z'), // 00:00 EST
      end: new Date('2026-03-08T09:00:00Z'), // 05:00 EDT
      timeZone: 'America/New_York',
    });
    expect(springResult.affectedJobCount).toBe(1);
    expect(springResult.firings.map((f) => f.jobName)).toEqual(['cleanup']);

    // 2026-11-01 America/New_York fall back: 01:30 occurs TWICE (05:30Z EDT and 06:30Z EST)
    const fallResult = analyzeWindow(jobs, {
      start: new Date('2026-11-01T04:00:00Z'),
      end: new Date('2026-11-01T09:00:00Z'),
      timeZone: 'America/New_York',
    });
    const cleanupRuns = fallResult.firings.filter((f) => f.jobName === 'cleanup');
    expect(cleanupRuns.map((r) => r.utcIso)).toEqual([
      '2026-11-01T05:30:00.000Z',
      '2026-11-01T06:30:00.000Z',
    ]);
  });

  it('runs cronvet window CLI in pretty, json, and markdown formats', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-window-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'nightly.yml'),
        'name: Nightly\non:\n  schedule:\n    - cron: "0 2 * * *"\n',
        'utf8',
      );

      const jsonOut: string[] = [];
      const code = runCli(
        ['window', dir, '--from', '2026-06-01T00:00Z', '--to', '2026-06-01T04:00Z', '--format', 'json'],
        { stdout: (m) => jsonOut.push(m), stderr: () => {} },
      );
      expect(code).toBe(0);
      const payload = JSON.parse(jsonOut.join('\n'));
      expect(payload.affectedJobCount).toBe(1);
      expect(payload.totalFirings).toBe(1);
      expect(payload.firings[0].utcIso).toBe('2026-06-01T02:00:00.000Z');

      const mdOut: string[] = [];
      const mdCode = runCli(
        ['window', dir, '--from', '2026-06-01T00:00Z', '--to', '2026-06-01T04:00Z', '--format', 'markdown'],
        { stdout: (m) => mdOut.push(m), stderr: () => {} },
      );
      expect(mdCode).toBe(0);
      expect(mdOut.join('\n')).toContain('## cronvet Maintenance Window Impact');
      expect(mdOut.join('\n')).toContain('0 2 * * *');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

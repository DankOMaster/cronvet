import { describe, expect, it } from 'vitest';
import { parseCron } from '../src/parser.js';
import {
  estimateMinIntervalMinutes,
  findDstIssues,
  findDstTransitions,
  getNextRuns,
  isValidTimeZone,
} from '../src/simulator.js';

describe('DST simulator', () => {
  it('validates IANA timezones', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
  });

  it('finds exact 2026 spring-forward and fall-back transitions for America/New_York', () => {
    const transitions = findDstTransitions('America/New_York', 2026);
    expect(transitions).toHaveLength(2);

    const spring = transitions.find((t) => t.kind === 'spring-forward');
    const fall = transitions.find((t) => t.kind === 'fall-back');

    expect(spring).toBeDefined();
    expect(spring?.offsetBeforeMinutes).toBe(-300);
    expect(spring?.offsetAfterMinutes).toBe(-240);
    expect(spring?.affectedMinutes).toHaveLength(60);
    // 2026-03-08 02:00..02:59 are skipped in New York
    expect(spring?.affectedMinutes[0]).toMatchObject({
      year: 2026,
      month: 3,
      day: 8,
      hour: 2,
      minute: 0,
    });

    expect(fall).toBeDefined();
    expect(fall?.offsetBeforeMinutes).toBe(-240);
    expect(fall?.offsetAfterMinutes).toBe(-300);
    expect(fall?.affectedMinutes).toHaveLength(60);
    // 2026-11-01 01:00..01:59 occur twice in New York
    expect(fall?.affectedMinutes[0]).toMatchObject({
      year: 2026,
      month: 11,
      day: 1,
      hour: 1,
      minute: 0,
    });
  });

  it('detects spring-forward skipped jobs and fall-back double-run jobs', () => {
    const skipped = parseCron('30 2 * * *');
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      const issues = findDstIssues(skipped.cron, 'America/New_York', 2026);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        kind: 'spring-forward-skip',
        date: '2026-03-08',
        wallTime: '02:30',
      });
    }

    const doubled = parseCron('30 1 * * *');
    expect(doubled.ok).toBe(true);
    if (doubled.ok) {
      const issues = findDstIssues(doubled.cron, 'America/New_York', 2026);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        kind: 'fall-back-double',
        date: '2026-11-01',
        wallTime: '01:30',
      });
    }

    // 06:00 never hits DST in New York
    const safe = parseCron('0 6 * * *');
    expect(safe.ok).toBe(true);
    if (safe.ok) {
      expect(findDstIssues(safe.cron, 'America/New_York', 2026)).toHaveLength(0);
    }
  });

  it('computes accurate upcoming runs and finds leap-day Feb 29', () => {
    const leap = parseCron('0 12 29 2 *');
    expect(leap.ok).toBe(true);
    if (!leap.ok) return;

    const runs = getNextRuns(leap.cron, {
      from: new Date('2026-01-01T00:00:00Z'),
      count: 1,
      timeZone: 'UTC',
      maxYears: 4,
    });

    expect(runs).toHaveLength(1);
    expect(runs[0]?.toISOString()).toBe('2028-02-29T12:00:00.000Z');
  });

  it('estimates minimum intervals accurately', () => {
    const every2 = parseCron('*/2 * * * *');
    const every15 = parseCron('*/15 * * * *');
    expect(every2.ok && estimateMinIntervalMinutes(every2.cron, 2026)).toBe(2);
    expect(every15.ok && estimateMinIntervalMinutes(every15.cron, 2026)).toBe(15);
  });
});

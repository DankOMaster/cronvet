import { describe, expect, it } from 'vitest';
import { explainCron, matchesDateParts, parseCron } from '../src/parser.js';

describe('parseCron', () => {
  it('parses a standard 5-field weekday schedule', () => {
    const res = parseCron('0 9 * * 1-5');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.cron.fieldCount).toBe(5);
    expect(res.cron.minute.values).toEqual([0]);
    expect(res.cron.hour.values).toEqual([9]);
    expect(res.cron.dayOfMonth.isWildcard).toBe(true);
    expect(res.cron.month.isWildcard).toBe(true);
    expect(res.cron.dayOfWeek.values).toEqual([1, 2, 3, 4, 5]);
  });

  it('parses month/weekday names and normalizes Sunday 7 to 0', () => {
    const res = parseCron('30 8 * JAN,DEC SUN,7');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.cron.month.values).toEqual([1, 12]);
    expect(res.cron.dayOfWeek.values).toEqual([0]);
  });

  it('distinguishes JUL and WED from extended selectors in lists and ranges', () => {
    const res = parseCron('0 9 * JUN-juL,SEP mon-Wed,FRI');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.cron.month.values).toEqual([6, 7, 9]);
    expect(res.cron.dayOfWeek.values).toEqual([1, 2, 3, 5]);
    expect(res.cron.normalized).toBe('0 9 * JUN-juL,SEP mon-Wed,FRI');
  });

  it('still rejects extended selectors alongside valid names', () => {
    for (const input of ['0 9 15W JUL *', '0 9 * * WEDL', '0 9 * * WED#2']) {
      expect(parseCron(input)).toMatchObject({ ok: false, error: expect.stringContaining('Unsupported Quartz') });
    }
  });

  it('expands standard @aliases', () => {
    const res = parseCron('@daily');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.cron.isAlias).toBe(true);
    expect(res.cron.normalized).toBe('0 0 * * *');
  });

  it('parses 6-field cron expressions with leading seconds', () => {
    const res = parseCron('0 */5 * * * *');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.cron.fieldCount).toBe(6);
    expect(res.cron.second?.values).toEqual([0]);
    expect(res.cron.minute.values).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it('rejects out-of-range values, bad steps, and Quartz tokens', () => {
    expect(parseCron('60 * * * *').ok).toBe(false);
    expect(parseCron('0 25 * * *').ok).toBe(false);
    expect(parseCron('*/0 * * * *').ok).toBe(false);
    expect(parseCron('0 9 ? * MON').ok).toBe(false);
    expect(parseCron('0 9 L * *').ok).toBe(false);
    expect(parseCron('* * *').ok).toBe(false);
  });
});

describe('matchesDateParts', () => {
  it('uses POSIX OR semantics when both dayOfMonth and dayOfWeek are restricted', () => {
    const res = parseCron('0 9 13 * 5');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Matches a Friday that is NOT the 13th
    expect(
      matchesDateParts(res.cron, {
        year: 2026,
        month: 3,
        day: 6,
        hour: 9,
        minute: 0,
        dayOfWeek: 5,
      }),
    ).toBe(true);

    // Matches the 13th that is NOT a Friday
    expect(
      matchesDateParts(res.cron, {
        year: 2026,
        month: 4,
        day: 13,
        hour: 9,
        minute: 0,
        dayOfWeek: 1,
      }),
    ).toBe(true);
  });
});

describe('explainCron', () => {
  it('produces clear human-readable descriptions', () => {
    expect(explainCron('0 9 * * 1-5')).toBe('At 09:00, on Monday through Friday');
    expect(explainCron('*/15 * * * *')).toBe('Every 15 minutes');
    expect(explainCron('0 9 13 * 5')).toContain('OR');
  });
});

import { describe, expect, it } from 'vitest';
import { CronAssertionError, expectCron } from '../src/test-helper.js';

describe('expectCron test helper', () => {
  it('passes chained assertions for a healthy schedule', () => {
    expect(() => {
      expectCron('15 6 * * 1-5')
        .toBeValid()
        .toAvoidDomDowOrTrap()
        .toBeDstSafe('America/New_York', 2026)
        .toHaveMinInterval(60)
        .toFireAtLeast(20, { inDays: 30, from: new Date('2026-01-01T00:00:00Z') });
    }).not.toThrow();
  });

  it('throws CronAssertionError on DST-unsafe, invalid, or OR-trap schedules', () => {
    expect(() => expectCron('30 2 * * *').toBeDstSafe('America/New_York', 2026)).toThrow(
      CronAssertionError,
    );
    expect(() => expectCron('0 9 13 * 5').toAvoidDomDowOrTrap()).toThrow(CronAssertionError);
    expect(() => expectCron('*/2 * * * *').toHaveMinInterval(5)).toThrow(CronAssertionError);
    expect(() => expectCron('not a cron').toBeValid()).toThrow(CronAssertionError);
  });
});

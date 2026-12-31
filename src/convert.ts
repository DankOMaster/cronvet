import { explainCron, parseCron } from './parser.js';
import { estimateMinIntervalMinutes } from './simulator.js';
import type { ParsedCron } from './types.js';

export type ConvertTarget =
  | 'posix'
  | 'github-actions'
  | 'aws-eventbridge'
  | 'quartz'
  | 'celery-beat'
  | 'nomad';

export const VALID_CONVERT_TARGETS: readonly ConvertTarget[] = [
  'posix',
  'github-actions',
  'aws-eventbridge',
  'quartz',
  'celery-beat',
  'nomad',
];

export type ConvertResult =
  | {
      ok: true;
      source: string;
      target: ConvertTarget;
      normalizedPosix: string;
      output: string;
      meaning: string;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
    };

const AWS_DOW_NAMES: Record<string, number> = {
  SUN: 1,
  MON: 2,
  TUE: 3,
  WED: 4,
  THU: 5,
  FRI: 6,
  SAT: 7,
};

function shiftAwsDowTokenToPosix(field: string): string | null {
  if (field === '*' || field === '?') return '*';

  const parts = field.split(',');
  const out: string[] = [];

  for (const part of parts) {
    const [rangePart, stepPart, extra] = part.split('/');
    if (!rangePart || extra !== undefined) return null;

    const mapAtom = (raw: string): string | null => {
      const upper = raw.toUpperCase();
      if (Object.prototype.hasOwnProperty.call(AWS_DOW_NAMES, upper)) {
        return String(AWS_DOW_NAMES[upper]! - 1);
      }
      if (/^[1-7]$/.test(raw)) {
        return String(Number.parseInt(raw, 10) - 1);
      }
      return null;
    };

    let mapped: string;
    if (rangePart === '*') {
      mapped = '*';
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) return null;
      const a = mapAtom(bounds[0]!);
      const b = mapAtom(bounds[1]!);
      if (a === null || b === null) return null;
      mapped = `${a}-${b}`;
    } else {
      const single = mapAtom(rangePart);
      if (single === null) return null;
      mapped = single;
    }

    out.push(stepPart !== undefined ? `${mapped}/${stepPart}` : mapped);
  }

  return out.join(',');
}

function shiftPosixDowFieldToOneBased(field: string): string {
  if (field === '*') return '*';

  const posixNameMap: Record<string, number> = {
    SUN: 0,
    MON: 1,
    TUE: 2,
    WED: 3,
    THU: 4,
    FRI: 5,
    SAT: 6,
  };

  const mapAtom = (raw: string): string => {
    const upper = raw.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(posixNameMap, upper)) {
      return String(posixNameMap[upper]! + 1);
    }
    if (/^\d+$/.test(raw)) {
      const n = Number.parseInt(raw, 10);
      const norm = n === 7 ? 0 : n;
      return String(norm + 1);
    }
    return raw;
  };

  return field
    .split(',')
    .map((part) => {
      const [rangePart, stepPart] = part.split('/');
      if (!rangePart) return part;
      let mapped: string;
      if (rangePart === '*') {
        mapped = '*';
      } else if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-');
        const mappedA = Number.parseInt(mapAtom(a!), 10);
        const mappedB = Number.parseInt(mapAtom(b!), 10);
        if (!Number.isNaN(mappedA) && !Number.isNaN(mappedB) && mappedA > mappedB) {
          // Handles POSIX ranges ending in 7 (Sunday), e.g. 5-7 (Fri-Sun) -> 1,6-7
          mapped = mappedA === 7 ? '1,7' : `1,${mappedA}-7`;
        } else {
          mapped = `${mapAtom(a!)}-${mapAtom(b!)}`;
        }
      } else {
        mapped = mapAtom(rangePart);
      }
      return stepPart !== undefined ? `${mapped}/${stepPart}` : mapped;
    })
    .join(',');
}

/**
 * Normalize an incoming schedule string (POSIX 5-field, `@alias`, 6-field with leading `0` second,
 * or AWS EventBridge `cron(...)`) into a parsed 5-field POSIX `ParsedCron`.
 */
function normalizeSourceToPosix(input: string): { ok: true; cron: ParsedCron; notes: string[] } | { ok: false; error: string } {
  const trimmed = input.trim();
  const notes: string[] = [];

  // Handle AWS EventBridge wrapper: cron(min hr dom mon dow year)
  const awsMatch = /^cron\(\s*([^)]+?)\s*\)$/i.exec(trimmed);
  if (awsMatch) {
    const fields = awsMatch[1]!.trim().split(/\s+/);
    if (fields.length !== 6) {
      return {
        ok: false,
        error: `AWS EventBridge cron(...) expects 6 fields (min hr dom mon dow year), got ${fields.length}.`,
      };
    }
    const [min, hr, dom, mon, dow, year] = fields as [string, string, string, string, string, string];
    if (year !== '*') {
      return {
        ok: false,
        error: `Cannot convert AWS EventBridge schedule with restricted year "${year}" to standard 5-field POSIX cron.`,
      };
    }
    // W is a day-of-month selector, but also starts the weekday WED.
    if (/[LW#]/i.test(dom) || /[L#]/i.test(dow)) {
      return {
        ok: false,
        error: 'Cannot convert AWS EventBridge extended selectors (L, W, #) to standard POSIX cron.',
      };
    }
    const posixDom = dom === '?' ? '*' : dom;
    const posixDow = shiftAwsDowTokenToPosix(dow);
    if (posixDow === null) {
      return {
        ok: false,
        error: `Invalid AWS EventBridge day-of-week field "${dow}".`,
      };
    }
    const posixExpr = `${min} ${hr} ${posixDom} ${mon} ${posixDow}`;
    const parsed = parseCron(posixExpr);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    notes.push('Normalized AWS EventBridge cron(...) input (shifted 1-7 SUN-SAT weekdays to POSIX 0-6).');
    return { ok: true, cron: parsed.cron, notes };
  }

  const parsed = parseCron(trimmed);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  if (parsed.cron.fieldCount === 6) {
    if (parsed.cron.second?.raw !== '0') {
      return {
        ok: false,
        error: `Cannot losslessly convert 6-field cron with non-zero seconds ("${parsed.cron.second?.raw}") to minute-resolution schedules.`,
      };
    }
    const fiveField = parsed.cron.normalized.split(/\s+/).slice(1).join(' ');
    const reparsed = parseCron(fiveField);
    if (!reparsed.ok) {
      return { ok: false, error: reparsed.error };
    }
    notes.push('Dropped leading zero-second field from 6-field input.');
    return { ok: true, cron: reparsed.cron, notes };
  }

  return { ok: true, cron: parsed.cron, notes };
}

function buildCeleryCrontab(cron: ParsedCron): string {
  const args: string[] = [];
  if (!cron.minute.isWildcard) args.push(`minute='${cron.minute.raw}'`);
  if (!cron.hour.isWildcard) args.push(`hour='${cron.hour.raw}'`);
  if (!cron.dayOfMonth.isWildcard) args.push(`day_of_month='${cron.dayOfMonth.raw}'`);
  if (!cron.month.isWildcard) args.push(`month_of_year='${cron.month.raw}'`);
  if (!cron.dayOfWeek.isWildcard) args.push(`day_of_week='${cron.dayOfWeek.raw}'`);
  return `crontab(${args.join(', ')})`;
}

/**
 * Convert a cron expression safely to another platform's cron dialect,
 * surfacing semantic caveats (such as DOM+DOW OR-vs-AND differences or platform limits).
 */
export function convertCron(input: string, target: ConvertTarget): ConvertResult {
  const norm = normalizeSourceToPosix(input);
  if (!norm.ok) {
    return { ok: false, error: norm.error };
  }

  const { cron, notes } = norm;
  const warnings: string[] = [...notes];
  const posix = cron.normalized;
  const [min, hr, dom, mon, dow] = posix.split(/\s+/) as [string, string, string, string, string];
  const meaning = explainCron(posix);

  const bothDaysRestricted = !cron.dayOfMonth.isWildcard && !cron.dayOfWeek.isWildcard;

  switch (target) {
    case 'posix':
    case 'nomad': {
      if (bothDaysRestricted) {
        warnings.push(
          'Both day-of-month and day-of-week are restricted; POSIX cron evaluates them with OR logic, not AND.',
        );
      }
      return {
        ok: true,
        source: input.trim(),
        target,
        normalizedPosix: posix,
        output: posix,
        meaning,
        warnings,
      };
    }

    case 'github-actions': {
      if (bothDaysRestricted) {
        warnings.push(
          'Both day-of-month and day-of-week are restricted; GitHub Actions evaluates them with POSIX OR logic.',
        );
      }
      const minInterval = estimateMinIntervalMinutes(cron);
      if (minInterval !== null && minInterval < 5) {
        warnings.push(
          `GitHub Actions enforces a 5-minute minimum schedule interval (this schedule runs every ${minInterval} minute(s)).`,
        );
      }
      if (cron.minute.values.length === 1 && cron.minute.values[0] === 0) {
        warnings.push(
          'GitHub Actions experiences heavy queue delays at minute :00; consider offsetting to an off-peak minute like :17.',
        );
      }
      return {
        ok: true,
        source: input.trim(),
        target,
        normalizedPosix: posix,
        output: posix,
        meaning,
        warnings,
      };
    }

    case 'aws-eventbridge': {
      if (bothDaysRestricted) {
        return {
          ok: false,
          error:
            'AWS EventBridge forbids restricting both day-of-month and day-of-week in the same expression (one must be "?"). Split into two rules instead.',
        };
      }
      const awsDom = !cron.dayOfWeek.isWildcard ? '?' : dom;
      const awsDow = !cron.dayOfWeek.isWildcard
        ? shiftPosixDowFieldToOneBased(dow)
        : '?';
      if (!cron.dayOfWeek.isWildcard) {
        warnings.push('Shifted weekday values from POSIX 0-6 (Sun=0) to AWS EventBridge 1-7 (Sun=1).');
      }
      const output = `cron(${min} ${hr} ${awsDom} ${mon} ${awsDow} *)`;
      return {
        ok: true,
        source: input.trim(),
        target,
        normalizedPosix: posix,
        output,
        meaning,
        warnings,
      };
    }

    case 'quartz': {
      if (bothDaysRestricted) {
        return {
          ok: false,
          error:
            'Quartz cron requires exactly one of day-of-month or day-of-week to be "?". Split into two triggers instead.',
        };
      }
      const qDom = !cron.dayOfWeek.isWildcard ? '?' : dom;
      const qDow = !cron.dayOfWeek.isWildcard
        ? shiftPosixDowFieldToOneBased(dow)
        : '?';
      if (!cron.dayOfWeek.isWildcard) {
        warnings.push('Shifted weekday values from POSIX 0-6 (Sun=0) to Quartz 1-7 (Sun=1).');
      }
      const output = `0 ${min} ${hr} ${qDom} ${mon} ${qDow}`;
      return {
        ok: true,
        source: input.trim(),
        target,
        normalizedPosix: posix,
        output,
        meaning,
        warnings,
      };
    }

    case 'celery-beat': {
      if (bothDaysRestricted) {
        warnings.push(
          'Semantic difference: Celery Beat requires BOTH day_of_month AND day_of_week to match, whereas POSIX cron uses OR.',
        );
      }
      const output = buildCeleryCrontab(cron);
      return {
        ok: true,
        source: input.trim(),
        target,
        normalizedPosix: posix,
        output,
        meaning,
        warnings,
      };
    }
  }
}

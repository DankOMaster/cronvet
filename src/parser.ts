import type {
  CronFieldName,
  CronParseResult,
  ParsedCron,
  ParsedCronField,
  ZonedDateParts,
} from './types.js';

/** Standard Vixie/POSIX cron shorthand aliases. */
export const CRON_ALIASES: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const DOW_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

const MONTH_LABELS = [
  '',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface FieldSpec {
  name: CronFieldName;
  min: number;
  max: number;
  names?: Record<string, number>;
  /** For dayOfWeek, both 0 and 7 represent Sunday; normalize 7 -> 0. */
  normalizeValue?: (val: number) => number;
}

const FIELD_SPECS: Record<CronFieldName, FieldSpec> = {
  second: { name: 'second', min: 0, max: 59 },
  minute: { name: 'minute', min: 0, max: 59 },
  hour: { name: 'hour', min: 0, max: 23 },
  dayOfMonth: { name: 'dayOfMonth', min: 1, max: 31 },
  month: { name: 'month', min: 1, max: 12, names: MONTH_NAMES },
  dayOfWeek: {
    name: 'dayOfWeek',
    min: 0,
    max: 7,
    names: DOW_NAMES,
    normalizeValue: (v) => (v === 7 ? 0 : v),
  },
};

function parseAtom(token: string, spec: FieldSpec): number | null {
  const lower = token.toLowerCase();
  if (spec.names && Object.prototype.hasOwnProperty.call(spec.names, lower)) {
    return spec.names[lower]!;
  }
  if (!/^\d+$/.test(token)) {
    return null;
  }
  const num = Number.parseInt(token, 10);
  if (Number.isNaN(num) || num < spec.min || num > spec.max) {
    return null;
  }
  return num;
}

function parseField(
  raw: string,
  spec: FieldSpec,
): { ok: true; field: ParsedCronField } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: `Empty ${spec.name} field.` };
  }

  // Ignore complete names only for this diagnostic. parseAtom still validates
  // the original tokens against the names allowed in this field.
  if (/[?LW#]/i.test(trimmed.replace(/\b(?:JUL|WED)\b/gi, ''))) {
    return {
      ok: false,
      error: `Unsupported Quartz/extended token "${trimmed}" in ${spec.name} field (standard POSIX cron does not support ?, L, W, or #).`,
    };
  }

  const values = new Set<number>();
  let hasStep = false;
  const parts = trimmed.split(',');

  for (const part of parts) {
    if (!part) {
      return {
        ok: false,
        error: `Empty list item in ${spec.name} field ("${trimmed}").`,
      };
    }

    const slashSegments = part.split('/');
    if (slashSegments.length > 2) {
      return {
        ok: false,
        error: `Invalid step syntax "${part}" in ${spec.name} field.`,
      };
    }

    const rangePart = slashSegments[0]!;
    const stepStr = slashSegments[1];
    let step = 1;

    if (stepStr !== undefined) {
      hasStep = true;
      if (!/^\d+$/.test(stepStr)) {
        return {
          ok: false,
          error: `Step "${stepStr}" in ${spec.name} field must be a positive integer.`,
        };
      }
      step = Number.parseInt(stepStr, 10);
      if (step <= 0) {
        return {
          ok: false,
          error: `Step "${stepStr}" in ${spec.name} field must be greater than 0.`,
        };
      }
    }

    // Clamp max when stepping over wildcards so dayOfWeek "*" produces 0..6 (not 0..7).
    const wildcardMax = spec.name === 'dayOfWeek' ? 6 : spec.max;

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = spec.min;
      end = wildcardMax;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
        return {
          ok: false,
          error: `Invalid range "${rangePart}" in ${spec.name} field.`,
        };
      }
      const parsedStart = parseAtom(bounds[0], spec);
      const parsedEnd = parseAtom(bounds[1], spec);
      if (parsedStart === null || parsedEnd === null) {
        return {
          ok: false,
          error: `Value out of range in "${rangePart}" for ${spec.name} (expected ${spec.min}-${spec.max}).`,
        };
      }
      if (parsedStart > parsedEnd) {
        return {
          ok: false,
          error: `Range start ${parsedStart} is greater than end ${parsedEnd} in ${spec.name} field ("${rangePart}").`,
        };
      }
      start = parsedStart;
      end = parsedEnd;
    } else {
      const single = parseAtom(rangePart, spec);
      if (single === null) {
        return {
          ok: false,
          error: `Invalid value "${rangePart}" in ${spec.name} field (expected ${spec.min}-${spec.max}).`,
        };
      }
      if (stepStr !== undefined) {
        // Standard Vixie cron: "5/15" means starting at 5, every 15 until max.
        start = single;
        end = wildcardMax;
      } else {
        start = single;
        end = single;
      }
    }

    for (let v = start; v <= end; v += step) {
      const normalized = spec.normalizeValue ? spec.normalizeValue(v) : v;
      values.add(normalized);
    }
  }

  const sorted = [...values].sort((a, b) => a - b);
  return {
    ok: true,
    field: {
      raw: trimmed,
      values: sorted,
      isWildcard: trimmed === '*',
      hasStep,
    },
  };
}

/**
 * Parse a 5-field POSIX cron expression, 6-field (seconds) expression,
 * or standard `@alias` into a structured `ParsedCron` AST.
 */
export function parseCron(input: string): CronParseResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Cron expression is empty.' };
  }

  let normalized = trimmed;
  let isAlias = false;

  if (trimmed.startsWith('@')) {
    const aliasKey = trimmed.toLowerCase();
    const expanded = CRON_ALIASES[aliasKey];
    if (!expanded) {
      return {
        ok: false,
        error: `Unknown cron alias "${trimmed}". Supported aliases: ${Object.keys(CRON_ALIASES).join(', ')}.`,
      };
    }
    normalized = expanded;
    isAlias = true;
  }

  const tokens = normalized.split(/\s+/);
  if (tokens.length !== 5 && tokens.length !== 6) {
    return {
      ok: false,
      error: `Expected 5 (or 6 with seconds) space-separated fields, got ${tokens.length} in "${trimmed}".`,
    };
  }

  const isSixField = tokens.length === 6;
  const fieldOrder: CronFieldName[] = isSixField
    ? ['second', 'minute', 'hour', 'dayOfMonth', 'month', 'dayOfWeek']
    : ['minute', 'hour', 'dayOfMonth', 'month', 'dayOfWeek'];

  const parsedFields: Partial<Record<CronFieldName, ParsedCronField>> = {};

  for (let i = 0; i < fieldOrder.length; i++) {
    const fieldName = fieldOrder[i]!;
    const result = parseField(tokens[i]!, FIELD_SPECS[fieldName]);
    if (!result.ok) {
      return { ok: false, error: result.error, field: fieldName };
    }
    parsedFields[fieldName] = result.field;
  }

  const cron: ParsedCron = {
    raw: trimmed,
    normalized: tokens.join(' '),
    isAlias,
    fieldCount: isSixField ? 6 : 5,
    second: parsedFields.second,
    minute: parsedFields.minute!,
    hour: parsedFields.hour!,
    dayOfMonth: parsedFields.dayOfMonth!,
    month: parsedFields.month!,
    dayOfWeek: parsedFields.dayOfWeek!,
  };

  return { ok: true, cron };
}

/**
 * Evaluate whether a parsed cron expression matches a specific wall-clock timestamp.
 *
 * Implements standard POSIX cron semantics:
 * When BOTH `dayOfMonth` and `dayOfWeek` are restricted (neither is `*`),
 * a date matches if EITHER `dayOfMonth` OR `dayOfWeek` matches.
 */
export function matchesDateParts(
  cron: ParsedCron,
  parts: ZonedDateParts,
): boolean {
  if (!cron.month.values.includes(parts.month)) return false;
  if (!cron.hour.values.includes(parts.hour)) return false;
  if (!cron.minute.values.includes(parts.minute)) return false;

  const domWild = cron.dayOfMonth.isWildcard;
  const dowWild = cron.dayOfWeek.isWildcard;
  const domMatch = cron.dayOfMonth.values.includes(parts.day);
  const dowMatch = cron.dayOfWeek.values.includes(parts.dayOfWeek);

  if (!domWild && !dowWild) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDayOfWeekList(values: number[]): string {
  if (values.length === 5 && values.join(',') === '1,2,3,4,5') {
    return 'Monday through Friday';
  }
  if (values.length === 2 && values.join(',') === '0,6') {
    return 'Saturday and Sunday';
  }
  return values.map((v) => DOW_LABELS[v] ?? String(v)).join(', ');
}

function formatMonthList(values: number[]): string {
  return values.map((v) => MONTH_LABELS[v] ?? String(v)).join(', ');
}

/**
 * Produce a concise, human-readable English description of a cron expression.
 */
export function explainCron(input: string): string {
  const parsed = parseCron(input);
  if (!parsed.ok) {
    return `Invalid cron expression: ${parsed.error}`;
  }

  const { cron } = parsed;
  const segments: string[] = [];

  // Time-of-day clause
  if (cron.minute.isWildcard && cron.hour.isWildcard) {
    segments.push('Every minute');
  } else if (cron.minute.raw.startsWith('*/') && cron.hour.isWildcard) {
    const step = cron.minute.raw.slice(2);
    segments.push(`Every ${step} minutes`);
  } else if (cron.minute.values.length === 1 && cron.hour.isWildcard) {
    const m = cron.minute.values[0]!;
    segments.push(m === 0 ? 'Every hour, on the hour' : `Every hour at minute :${pad2(m)}`);
  } else if (cron.minute.values.length === 1 && cron.hour.raw.startsWith('*/')) {
    const step = cron.hour.raw.slice(2);
    const m = cron.minute.values[0]!;
    segments.push(`Every ${step} hours at minute :${pad2(m)}`);
  } else if (cron.minute.values.length === 1 && cron.hour.values.length === 1) {
    segments.push(`At ${pad2(cron.hour.values[0]!)}:${pad2(cron.minute.values[0]!)}`);
  } else {
    const minPart = cron.minute.isWildcard
      ? 'every minute'
      : `minute ${cron.minute.raw}`;
    const hourPart = cron.hour.isWildcard
      ? 'every hour'
      : `hour ${cron.hour.raw}`;
    segments.push(`At ${minPart} of ${hourPart}`);
  }

  // Day-of-month & day-of-week clauses (reflecting POSIX OR semantics when both set)
  if (!cron.dayOfMonth.isWildcard && !cron.dayOfWeek.isWildcard) {
    segments.push(
      `on day ${cron.dayOfMonth.raw} of the month OR on ${formatDayOfWeekList(cron.dayOfWeek.values)}`,
    );
  } else if (!cron.dayOfMonth.isWildcard) {
    segments.push(`on day ${cron.dayOfMonth.raw} of the month`);
  } else if (!cron.dayOfWeek.isWildcard) {
    segments.push(`on ${formatDayOfWeekList(cron.dayOfWeek.values)}`);
  }

  // Month clause
  if (!cron.month.isWildcard) {
    segments.push(`in ${formatMonthList(cron.month.values)}`);
  }

  // Seconds note if 6-field
  if (cron.fieldCount === 6 && cron.second) {
    segments.push(`(6-field cron, second: ${cron.second.raw})`);
  }

  return segments.join(', ');
}

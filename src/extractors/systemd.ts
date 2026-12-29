import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

const ALIASES: Readonly<Record<string, string>> = {
  minutely: '* * * * *',
  hourly: '0 * * * *',
  daily: '0 0 * * *',
  weekly: '0 0 * * 1', // systemd's week starts on Monday
  monthly: '0 0 1 * *',
  yearly: '0 0 1 1 *',
  annually: '0 0 1 1 *',
  quarterly: '0 0 1 1,4,7,10 *',
  semiannually: '0 0 1 1,7 *',
};

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function normalizedValues(values: Set<number>, count: number): string {
  return values.size === count ? '*' : [...values].sort((a, b) => a - b).join(',');
}

/** Expand systemd's start/repetition and inclusive start..end/repetition.
 * Expansion stays bounded by the destination field (at most 60 values). */
function numericField(field: string, min: number, max: number): string | undefined {
  if (field === '*') return '*';
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(\d{1,2})(?:\.\.(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return;
    const start = Number(match[1]);
    const end = match[2] !== undefined ? Number(match[2]) : match[3] !== undefined ? max : start;
    const step = match[3] === undefined ? 1 : Number(match[3]);
    if (start < min || end > max || start > end || step < 1 || step > max - min + 1) return;
    for (let n = start; n <= end; n += step) values.add(n);
  }
  return normalizedValues(values, max - min + 1);
}

function weekdayIndex(name: string): number {
  const lower = name.toLowerCase();
  return WEEKDAYS.findIndex((day) => day === lower || day.slice(0, 3) === lower);
}

function weekdayField(field: string): string | undefined {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const range = part.split('..');
    if (range.length > 2) return;
    const start = weekdayIndex(range[0]!);
    const end = range.length === 2 ? weekdayIndex(range[1]!) : start;
    if (start < 0 || end < start) return;
    // systemd orders Mon..Sun; POSIX uses 0 for Sunday.
    for (let n = start; n <= end; n++) values.add((n + 1) % 7);
  }
  return normalizedValues(values, 7);
}

type Calendar = Pick<CronJobEntry, 'expression' | 'timeZone' | 'timeZoneSource'>;

/** Only calendar expressions whose nominal wall-clock dates map exactly to
 * five-field POSIX cron; see systemd.time(7). No runtime evaluation. */
function parseCalendar(value: string): Calendar | undefined {
  const parts = value.trim().split(/\s+/);
  const last = parts.at(-1);
  let timeZone: string | undefined;
  if (last === 'UTC' || last?.includes('/') && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(last)) {
    if (!isValidTimeZone(last)) return;
    timeZone = parts.pop();
  }
  const timeZoneSource = timeZone === undefined ? 'inferred' : 'explicit';
  if (parts.length === 1 && Object.hasOwn(ALIASES, parts[0]!)) {
    return { expression: ALIASES[parts[0]!]!, timeZone, timeZoneSource };
  }
  if (parts.length === 0) return;

  let dow = '*';
  let hasWeekday = false;
  if (/^[A-Za-z]/.test(parts[0]!)) {
    const normalized = weekdayField(parts.shift()!);
    if (normalized === undefined) return;
    dow = normalized;
    hasWeekday = true;
  }
  let month = '*';
  let dom = '*';
  let hasDate = false;
  if (parts.length > 0 && !parts[0]!.includes(':')) {
    const date = parts.shift()!.split('-');
    if (date.length === 3) {
      if (date.shift() !== '*') return; // POSIX cron cannot restrict the year
    }
    if (date.length !== 2) return;
    const normalizedMonth = numericField(date[0]!, 1, 12);
    const normalizedDay = numericField(date[1]!, 1, 31);
    if (normalizedMonth === undefined || normalizedDay === undefined) return;
    month = normalizedMonth;
    dom = normalizedDay;
    hasDate = true;
  }
  let hour = '0';
  let minute = '0';
  if (parts.length === 1) {
    const time = parts[0]!.split(':');
    if (time.length !== 2 && time.length !== 3) return;
    if (time.length === 3 && !/^0{1,2}$/.test(time[2]!)) return;
    const normalizedHour = numericField(time[0]!, 0, 23);
    const normalizedMinute = numericField(time[1]!, 0, 59);
    if (normalizedHour === undefined || normalizedMinute === undefined) return;
    hour = normalizedHour;
    minute = normalizedMinute;
  } else if (parts.length !== 0 || (!hasDate && !hasWeekday)) return;
  // systemd requires both date and weekday to match, unlike POSIX OR.
  if (dom !== '*' && dow !== '*') return;
  return { expression: `${minute} ${hour} ${dom} ${month} ${dow}`, timeZone, timeZoneSource };
}

/** systemd.syntax(7): a backslash at the end joins physical lines with a
 * space; comment-only lines between continuation lines are ignored. */
function* logicalLines(content: string): Iterable<{ text: string; line: number }> {
  let pending = '';
  let startLine = 0;
  for (const [index, physical] of content.split(/\r?\n/).entries()) {
    const text = physical.trim();
    if (text.startsWith('#') || text.startsWith(';')) continue;
    if (startLine === 0) startLine = index + 1;
    if (text.endsWith('\\')) {
      pending += text.slice(0, -1) + ' ';
      continue;
    }
    yield { text: (pending + text).trim(), line: startLine };
    pending = '';
    startLine = 0;
  }
}

// An empty assignment to a timer expression resets all previous timer expressions.
const TIMER_EXPRESSION_KEYS = new Set([
  'OnCalendar', 'OnActiveSec', 'OnBootSec', 'OnStartupSec',
  'OnUnitActiveSec', 'OnUnitInactiveSec',
]);

function zeroDelay(value: string): boolean {
  return value === '' || /^0+(?:\.0+)?\s*(?:s|sec|seconds?|ms|msec|us|usec|min|m|h)?$/i.test(value);
}

/** Multiple OnCalendar= entries in the same standalone unit are triggers for
 * one service, not independent jobs. */
export function sameSystemdUnit(a: CronJobEntry, b: CronJobEntry): boolean {
  return a.platform === 'systemd' && b.platform === 'systemd' && a.file === b.file;
}

export const systemdTimerExtractor: Extractor = {
  id: 'systemd',
  name: 'systemd timer',

  matches(relativePath) {
    return relativePath.endsWith('.timer');
  },

  extract(content, file) {
    let inTimer = false;
    let randomDelay = false;
    let randomOffset = false;
    let jobs: CronJobEntry[] = [];
    const jobName = file.split('/').at(-1)!;

    for (const { text, line } of logicalLines(content)) {
      if (text.startsWith('[')) {
        inTimer = text === '[Timer]';
        continue;
      }
      if (!inTimer) continue;
      const assignment = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(text);
      if (!assignment) continue;
      const key = assignment[1]!;
      const value = assignment[2]!.trim();
      if (value === '' && TIMER_EXPRESSION_KEYS.has(key)) {
        jobs = [];
      } else if (key === 'RandomizedDelaySec') {
        randomDelay = !zeroDelay(value);
      } else if (key === 'RandomizedOffsetSec') {
        randomOffset = !zeroDelay(value);
      } else if (key === 'OnCalendar') {
        const calendar = parseCalendar(value);
        if (calendar) jobs.push({ ...calendar, platform: 'systemd', file, line, jobName });
      }
    }
    // A randomized timer doesn't have the fixed wall-clock schedule cronvet models.
    return randomDelay || randomOffset ? [] : jobs;
  },
};

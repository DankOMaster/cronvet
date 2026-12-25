import type { CronJobEntry, Extractor } from '../types.js';

// AWS uses a trailing year, not leading seconds. Never turn a year-limited
// schedule into one that repeats every year.
export function normalizeAwsCron(value: string): string | undefined {
  const match = /^cron\(([^()]+)\)$/.exec(value);
  if (!match) return;
  const fields = match[1]!.trim().split(/\s+/);
  if (fields.length !== 6 || fields.pop() !== '*') return;
  if (fields[2] === '?') fields[2] = '*';
  // Sunday is 1 in EventBridge and 0 in POSIX. Leave step sizes alone.
  fields[4] = fields[4] === '?' ? '*' : fields[4]!.replace(
    /(^|[,-])([1-7])(?=$|[,-/])/g,
    (_, prefix, day) => prefix + (Number(day) - 1),
  );
  return fields.join(' ');
}

interface Schedule {
  type?: string;
  zone?: string;
  schedule?: { key: string; value: string; line: number };
}

/** Read literal block-style YAML properties, scoped to one resource or SAM event. */
export const awsEventBridgeExtractor: Extractor = {
  id: 'aws-eventbridge',
  name: 'AWS EventBridge',

  matches(relativePath) {
    return /(^|[/\\])template\.ya?ml$/i.test(relativePath);
  },

  extract(content, file) {
    const entries: CronJobEntry[] = [];
    const parents: { indent: number; key: string }[] = [];
    const schedules = new Map<string, Schedule>();

    for (const [index, line] of content.split(/\r?\n/).entries()) {
      if (/^\s*(#|$)/.test(line)) continue;
      const indent = line.length - line.trimStart().length;
      while (parents.length && parents.at(-1)!.indent >= indent) parents.pop();
      const pair = /^([\w-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!pair) continue;
      const key = pair[1]!;
      const raw = pair[2]!.replace(/(^|\s+)#.*$/, '').trim();
      // Only descend through the six mapping levels used by SAM events.
      if (parents.length > 6) continue;
      if (!raw && key !== 'ScheduleExpressionTimezone') {
        parents.push({ indent, key });
        continue;
      }

      const path = parents.map((p) => p.key).join('/');
      const scope = /^Resources\/([\w-]+(?:\/Properties\/Events\/[\w-]+)?)(\/Properties)?$/.exec(path);
      if (!scope) continue;
      const id = scope[1]!;
      const item: Schedule = schedules.get(id) ?? {};
      const value = raw.replace(/^(['"])(.*)\1$/, '$2');
      if (!scope[2] && key === 'Type') item.type = value;
      else if (scope[2] && key === 'ScheduleExpressionTimezone') item.zone = value;
      else if (scope[2] && (key === 'Schedule' || key === 'ScheduleExpression')) {
        item.schedule = { key, value, line: index + 1 };
      } else continue;
      schedules.set(id, item);
    }

    for (const [id, { type, zone, schedule }] of schedules) {
      if (!schedule) continue;
      const sam = id.includes('/');
      if (sam) {
        const resource = schedules.get(id.split('/')[0]!);
        if (resource?.type !== 'AWS::Serverless::Function' &&
            resource?.type !== 'AWS::Serverless::StateMachine') continue;
      }
      const scheduler = type === (sam ? 'ScheduleV2' : 'AWS::Scheduler::Schedule');
      if (!scheduler && type !== (sam ? 'Schedule' : 'AWS::Events::Rule')) continue;
      if (schedule.key !== (type === 'Schedule' ? 'Schedule' : 'ScheduleExpression')) continue;
      const expression = normalizeAwsCron(schedule.value);
      if (!expression) continue;
      if (scheduler && zone !== undefined && !/^[\w+./-]+$/.test(zone)) continue;
      const timeZone = scheduler ? zone : undefined;
      entries.push({
        platform: 'aws-eventbridge', file, expression, line: schedule.line,
        jobName: id.split('/').at(-1),
        timeZone: timeZone || 'UTC',
        timeZoneSource: timeZone ? 'explicit' : 'platform-default',
      });
    }
    return entries;
  },
};

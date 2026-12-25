import { CRON_ALIASES } from '../parser.js';
import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

export const crontabExtractor: Extractor = {
  id: 'crontab',
  name: 'Unix crontab',

  matches(relativePath: string): boolean {
    return /(?:^|\/)(?:crontab|[^/]+\.cron|cron\.d\/[^/]+)$/.test(relativePath.replace(/\\/g, '/'));
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    const jobs: CronJobEntry[] = [];
    let timeZone: string | undefined;
    for (const [index, raw] of content.split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;

      const assignment = line.match(/^([A-Za-z_]\w*)\s*=\s*(.*)$/);
      if (assignment) {
        if (assignment[1] === 'CRON_TZ' || assignment[1] === 'TZ') {
          const value = assignment[2]!.replace(/^(["'])(.*)\1$/, '$2').trim();
          timeZone = value && isValidTimeZone(value) ? value : undefined;
        }
        continue;
      }

      // Keep the schedule only. Usernames and commands can contain sensitive data.
      const fields = line.split(/\s+/, 6);
      const first = fields[0]!;
      const alias = first.startsWith('@');
      if (alias && !Object.hasOwn(CRON_ALIASES, first.toLowerCase())) continue;
      const count = alias ? 1 : 5;
      if (fields.length <= count) continue;
      jobs.push({
        expression: fields.slice(0, count).join(' '),
        platform: 'crontab',
        file: relativePath,
        line: index + 1,
        timeZone,
        timeZoneSource: timeZone ? 'explicit' : 'inferred',
      });
    }
    return jobs;
  },
};

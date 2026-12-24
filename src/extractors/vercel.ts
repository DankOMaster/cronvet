import type { CronJobEntry, Extractor } from '../types.js';

interface VercelCronConfig {
  crons?: Array<{
    path?: unknown;
    schedule?: unknown;
  }>;
}

/**
 * Find the 1-indexed line number of the Nth occurrence of a JSON `"schedule"` property.
 */
function findScheduleLineNumbers(content: string): number[] {
  const lines = content.split(/\r?\n/);
  const matchedLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/"schedule"\s*:/.test(lines[i]!)) {
      matchedLines.push(i + 1);
    }
  }
  return matchedLines;
}

/**
 * Extracts cron jobs defined in `vercel.json` (`crons[].schedule`).
 */
export const vercelExtractor: Extractor = {
  id: 'vercel',
  name: 'Vercel',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /(^|\/)vercel\.json$/i.test(normalized);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    let parsed: VercelCronConfig;
    try {
      parsed = JSON.parse(content) as VercelCronConfig;
    } catch {
      return [];
    }

    if (!parsed || !Array.isArray(parsed.crons)) {
      return [];
    }

    const scheduleLines = findScheduleLineNumbers(content);
    const entries: CronJobEntry[] = [];
    let scheduleIndex = 0;

    for (const item of parsed.crons) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.schedule !== 'string') continue;

      const line = scheduleLines[scheduleIndex] ?? 1;
      scheduleIndex++;

      entries.push({
        expression: item.schedule.trim(),
        platform: 'vercel',
        file: relativePath,
        line,
        jobName: typeof item.path === 'string' ? item.path : undefined,
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      });
    }

    return entries;
  },
};

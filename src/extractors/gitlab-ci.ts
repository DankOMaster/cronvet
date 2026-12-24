import type { CronJobEntry, Extractor } from '../types.js';

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end !== -1 ? trimmed.slice(1, end).trim() : trimmed.slice(1).trim();
  }
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end !== -1 ? trimmed.slice(1, end).trim() : trimmed.slice(1).trim();
  }
  const hashIdx = trimmed.indexOf('#');
  return (hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed).trim();
}

/**
 * Extracts cron schedule definitions from GitLab CI schedule-as-code files
 * (`.gitlab-ci.yml`, `.gitlab/schedules.yml`, `.gitlab/pipeline-schedules.yml`).
 *
 * Recognizes `cron:` and optional sibling `cron_timezone:` fields.
 */
export const gitlabCiExtractor: Extractor = {
  id: 'gitlab-ci',
  name: 'GitLab CI',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /(^|\/)(\.gitlab-ci\.ya?ml|\.gitlab\/(?:pipeline-)?schedules\.ya?ml)$/i.test(
      normalized,
    );
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    const lines = content.split(/\r?\n/);
    const entries: CronJobEntry[] = [];

    let currentDescription: string | undefined;
    let pendingEntry: CronJobEntry | null = null;
    let pendingIndent = -1;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const indent = line.length - line.trimStart().length;

      // Flush pending entry if we left its YAML object scope
      if (pendingEntry && indent < pendingIndent) {
        entries.push(pendingEntry);
        pendingEntry = null;
      }

      const descMatch = trimmed.match(/^(?:-\s+)?(?:description|name)\s*:\s*(.+)$/i);
      if (descMatch && descMatch[1]) {
        const label = unquote(descMatch[1]);
        if (pendingEntry && indent >= pendingIndent) {
          pendingEntry.jobName = label;
        } else {
          currentDescription = label;
        }
        continue;
      }

      const cronMatch = trimmed.match(/^(?:-\s+)?cron\s*:\s*(.+)$/i);
      if (cronMatch && cronMatch[1]) {
        if (pendingEntry) {
          entries.push(pendingEntry);
        }
        const expression = unquote(cronMatch[1]);
        pendingIndent = trimmed.startsWith('-') ? indent + 2 : indent;
        pendingEntry = {
          expression,
          platform: 'gitlab-ci',
          file: relativePath,
          line: i + 1,
          jobName: currentDescription,
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        };
        currentDescription = undefined;
        continue;
      }

      const tzMatch = trimmed.match(/^cron_timezone\s*:\s*(.+)$/i);
      if (tzMatch && tzMatch[1] && pendingEntry) {
        const tz = unquote(tzMatch[1]);
        if (tz) {
          pendingEntry.timeZone = tz;
          pendingEntry.timeZoneSource = 'explicit';
        }
      }
    }

    if (pendingEntry) {
      entries.push(pendingEntry);
    }

    return entries;
  },
};

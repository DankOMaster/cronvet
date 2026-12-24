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
 * Extracts cron jobs from Render Blueprint files (`render.yaml` / `render.yml`),
 * targeting services with `type: cron` and a `schedule:` field.
 */
export const renderExtractor: Extractor = {
  id: 'render',
  name: 'Render',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /(^|\/)render\.ya?ml$/i.test(normalized);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    const lines = content.split(/\r?\n/);
    const entries: CronJobEntry[] = [];

    let currentType: string | undefined;
    let currentName: string | undefined;
    let pendingSchedule: { expr: string; line: number } | undefined;

    const flush = (): void => {
      if (currentType === 'cron' && pendingSchedule) {
        entries.push({
          expression: pendingSchedule.expr,
          platform: 'render',
          file: relativePath,
          line: pendingSchedule.line,
          jobName: currentName,
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        });
      }
      currentType = undefined;
      currentName = undefined;
      pendingSchedule = undefined;
    };

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      // New service list item under `services:`
      if (/^-\s+/.test(trimmed)) {
        flush();
      }

      const typeMatch = trimmed.match(/^(?:-\s+)?type\s*:\s*(.+)$/i);
      if (typeMatch && typeMatch[1]) {
        currentType = unquote(typeMatch[1]).toLowerCase();
        continue;
      }

      const nameMatch = trimmed.match(/^(?:-\s+)?name\s*:\s*(.+)$/i);
      if (nameMatch && nameMatch[1]) {
        currentName = unquote(nameMatch[1]);
        continue;
      }

      const schedMatch = trimmed.match(/^(?:-\s+)?schedule\s*:\s*(.+)$/i);
      if (schedMatch && schedMatch[1]) {
        pendingSchedule = { expr: unquote(schedMatch[1]), line: i + 1 };
      }
    }

    flush();
    return entries;
  },
};

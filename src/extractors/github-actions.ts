import type { CronJobEntry, Extractor } from '../types.js';

function stripYamlCommentAndQuotes(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';

  // Single-quoted YAML string: '...'
  if (trimmed.startsWith("'")) {
    const endIdx = trimmed.indexOf("'", 1);
    return endIdx !== -1 ? trimmed.slice(1, endIdx).trim() : trimmed.slice(1).trim();
  }

  // Double-quoted YAML string: "..."
  if (trimmed.startsWith('"')) {
    const endIdx = trimmed.indexOf('"', 1);
    return endIdx !== -1 ? trimmed.slice(1, endIdx).trim() : trimmed.slice(1).trim();
  }

  // Unquoted value: strip trailing `# comment`
  const hashIdx = trimmed.indexOf('#');
  return (hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed).trim();
}

/**
 * Extracts scheduled workflow cron expressions from `.github/workflows/*.yml|yaml`.
 *
 * Uses a lightweight, indentation-aware scanner so we preserve exact 1-indexed
 * line numbers without requiring any external YAML parser dependency.
 */
export const githubActionsExtractor: Extractor = {
  id: 'github-actions',
  name: 'GitHub Actions',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(normalized);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    const lines = content.split(/\r?\n/);
    const entries: CronJobEntry[] = [];

    let workflowName: string | undefined;
    let inScheduleBlock = false;
    let scheduleIndent = -1;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();

      // Skip blank lines and full-line comments
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }

      const indent = line.length - line.trimStart().length;

      // Capture top-level workflow `name:` for friendlier diagnostics
      if (indent === 0 && /^name\s*:/i.test(trimmed)) {
        const val = trimmed.replace(/^name\s*:/i, '');
        const parsedName = stripYamlCommentAndQuotes(val);
        if (parsedName) {
          workflowName = parsedName;
        }
      }

      // Detect entry into `schedule:` block (under `on:`)
      if (/^schedule\s*:\s*(#.*)?$/i.test(trimmed)) {
        inScheduleBlock = true;
        scheduleIndent = indent;
        continue;
      }

      // Exit `schedule:` block once indentation returns to or above `schedule:`
      if (inScheduleBlock && indent <= scheduleIndent) {
        inScheduleBlock = false;
        scheduleIndent = -1;
      }

      if (!inScheduleBlock) {
        continue;
      }

      // Match `- cron: '...'` or `cron: '...'` inside `schedule:`
      const cronMatch = trimmed.match(/^(?:-\s+)?cron\s*:\s*(.+)$/i);
      if (cronMatch && cronMatch[1]) {
        const expression = stripYamlCommentAndQuotes(cronMatch[1]);
        entries.push({
          expression,
          platform: 'github-actions',
          file: relativePath,
          line: i + 1,
          jobName: workflowName,
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        });
      }
    }

    return entries;
  },
};

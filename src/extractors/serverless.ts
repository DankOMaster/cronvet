import type { CronJobEntry, Extractor } from '../types.js';
import { normalizeAwsCron } from './aws-eventbridge.js';

/** Read literal schedules under functions.<name>.events in block-style YAML. */
export const serverlessExtractor: Extractor = {
  id: 'serverless',
  name: 'Serverless Framework',

  matches(relativePath) {
    return /(^|[/\\])serverless\.ya?ml$/i.test(relativePath);
  },

  extract(content, file) {
    const entries: CronJobEntry[] = [];
    const parents: { indent: number; key: string }[] = [];

    for (const [index, line] of content.split(/\r?\n/).entries()) {
      const text = line.trim();
      if (!text || text.startsWith('#')) continue;
      const indent = line.length - line.trimStart().length;
      // YAML allows a sequence to line up with its parent key.
      while (parents.length) {
        const last = parents.at(-1)!;
        if (last.indent < indent) break;
        if (last.indent === indent && last.key === 'events' && text.startsWith('- ')) break;
        parents.pop();
      }

      const pair = /^(-\s+)?([\w-]+)\s*:\s*(.*)$/.exec(text);
      if (!pair || parents.length > 4) continue;
      const key = pair[1] ? '- ' + pair[2] : pair[2]!;
      const raw = pair[3]!.replace(/(^|\s+)#.*$/, '').trim();
      // Block scalar contents are text, even when they look like schedule keys.
      if (!raw || /^[|>]/.test(raw)) {
        parents.push({ indent: indent + (pair[1]?.length ?? 0), key: raw ? '' : key });
        continue;
      }

      const [root, fn, events, event] = parents;
      if (root?.key !== 'functions' || !fn?.key || events?.key !== 'events') continue;
      const shorthand = !event && key === '- schedule';
      const object = event?.key === '- schedule' && key === 'rate';
      if (!shorthand && !object) continue;

      const expression = normalizeAwsCron(raw.replace(/^(['"])(.*)\1$/, '$2'));
      if (!expression) continue;
      entries.push({
        platform: 'serverless', file, expression, line: index + 1,
        jobName: fn.key, timeZone: 'UTC', timeZoneSource: 'platform-default',
      });
    }
    return entries;
  },
};

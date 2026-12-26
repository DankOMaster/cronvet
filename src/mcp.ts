import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { convertCron, VALID_CONVERT_TARGETS } from './convert.js';
import type { ConvertTarget } from './convert.js';
import { calculateScheduleBudget, diffGitSchedules } from './diff.js';
import { scanDirectory } from './extractors/index.js';
import { checkProject } from './index.js';
import { explainCron, parseCron } from './parser.js';
import { findDstIssues, formatZonedDate, getNextRuns, isValidTimeZone } from './simulator.js';
import { suggestStaggeredSchedules } from './stagger.js';
import { analyzeWindow, parseWindowTimestamp } from './window.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { version: string };

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cronvet_check',
    description:
      'Scan a project directory across 15+ platforms for cron syntax errors, impossible dates, POSIX DOM+DOW OR traps, DST skips/double-runs, platform limits, and thundering-herd collisions.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory path to scan (defaults to ".")' },
        timeZone: { type: 'string', description: 'Optional IANA timezone for DST analysis (e.g. America/New_York)' },
        year: { type: 'number', description: 'Calendar year for DST simulation (default: current year)' },
        ignoreRules: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of rule IDs to ignore (e.g. ["CV005"])',
        },
      },
    },
  },
  {
    name: 'cronvet_explain',
    description:
      'Explain a cron expression in plain English, preview upcoming run timestamps in an IANA timezone, and check for DST spring-forward skips or fall-back double-runs.',
    inputSchema: {
      type: 'object',
      required: ['expression'],
      properties: {
        expression: { type: 'string', description: 'Cron expression or alias (e.g. "30 2 * * *" or "@daily")' },
        timeZone: { type: 'string', description: 'IANA timezone (default: "UTC")' },
        year: { type: 'number', description: 'Calendar year for DST checks' },
        count: { type: 'number', description: 'Number of upcoming runs to compute (default: 5)' },
      },
    },
  },
  {
    name: 'cronvet_convert',
    description:
      'Convert a cron expression safely between platform dialects (posix, github-actions, aws-eventbridge, quartz, celery-beat, nomad) with weekday shifting and semantic warnings.',
    inputSchema: {
      type: 'object',
      required: ['expression', 'target'],
      properties: {
        expression: { type: 'string', description: 'Source cron expression (POSIX, @alias, 6-field, or AWS cron(...))' },
        target: {
          type: 'string',
          enum: [...VALID_CONVERT_TARGETS],
          description: 'Destination platform dialect',
        },
      },
    },
  },
  {
    name: 'cronvet_window',
    description:
      'List every scheduled job in a repository that fires during a planned maintenance or deployment window, accurately modeling per-job timezones and DST transitions.',
    inputSchema: {
      type: 'object',
      required: ['from', 'to'],
      properties: {
        dir: { type: 'string', description: 'Directory path to scan (defaults to ".")' },
        from: { type: 'string', description: 'ISO-8601 window start timestamp (e.g. "2026-03-08T01:00Z")' },
        to: { type: 'string', description: 'ISO-8601 window end timestamp (e.g. "2026-03-08T05:00Z")' },
        timeZone: { type: 'string', description: 'Display and fallback IANA timezone (default: "UTC")' },
      },
    },
  },
  {
    name: 'cronvet_stagger',
    description:
      'Detect colliding thundering-herd schedules in a repository and propose non-colliding, DST-safe staggered replacement expressions.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory path to scan (defaults to ".")' },
        timeZone: { type: 'string', description: 'Audit IANA timezone for DST avoidance' },
        year: { type: 'number', description: 'Calendar year for DST checks' },
        stepMinutes: { type: 'number', description: 'Preferred spacing in minutes (default: 7)' },
      },
    },
  },
  {
    name: 'cronvet_budget',
    description:
      'Estimate monthly and annual execution counts per scheduled job and per platform across a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Directory path to scan (defaults to ".")' },
        timeZone: { type: 'string', description: 'Fallback IANA timezone (default: "UTC")' },
        year: { type: 'number', description: 'Calendar year' },
      },
    },
  },
  {
    name: 'cronvet_diff',
    description:
      'Compare scheduled jobs between a base git ref (e.g. "main") and either another ref or the current working tree, reporting added/removed/modified schedules, monthly run delta, and new diagnostics.',
    inputSchema: {
      type: 'object',
      required: ['baseRef'],
      properties: {
        dir: { type: 'string', description: 'Repository directory path (defaults to ".")' },
        baseRef: { type: 'string', description: 'Base git ref (e.g. "main", "HEAD~1")' },
        headRef: { type: 'string', description: 'Optional head git ref (omit to compare working tree)' },
        timeZone: { type: 'string', description: 'Optional IANA timezone for DST analysis' },
        year: { type: 'number', description: 'Calendar year for DST simulation' },
      },
    },
  },
];

function toolOk(payload: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

function toolError(message: string): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  const tz = typeof args.timeZone === 'string' && args.timeZone.trim() ? args.timeZone.trim() : undefined;
  if (tz && !isValidTimeZone(tz)) {
    return toolError(`Unknown IANA timezone "${tz}".`);
  }
  const year = typeof args.year === 'number' && Number.isInteger(args.year)
    ? args.year
    : new Date().getUTCFullYear();

  try {
    switch (name) {
      case 'cronvet_check': {
        const dir = typeof args.dir === 'string' && args.dir ? args.dir : '.';
        const ignoreRules = Array.isArray(args.ignoreRules)
          ? args.ignoreRules.filter((r): r is string => typeof r === 'string')
          : undefined;
        const result = checkProject(dir, { timeZone: tz, year, ignoreRules });
        return toolOk(result);
      }

      case 'cronvet_explain': {
        const expression = typeof args.expression === 'string' ? args.expression : '';
        if (!expression) return toolError('Missing required argument "expression".');
        const parsed = parseCron(expression);
        if (!parsed.ok) return toolError(`Invalid cron expression "${expression}": ${parsed.error}`);
        const effectiveTz = tz ?? 'UTC';
        const count = typeof args.count === 'number' && args.count > 0 ? Math.min(50, Math.floor(args.count)) : 5;
        const dstIssues = findDstIssues(parsed.cron, effectiveTz, year);
        const runs = getNextRuns(parsed.cron, { count, timeZone: effectiveTz });
        return toolOk({
          expression: parsed.cron.raw,
          normalized: parsed.cron.normalized,
          meaning: explainCron(expression),
          timeZone: effectiveTz,
          domDowOrTrap: !parsed.cron.dayOfMonth.isWildcard && !parsed.cron.dayOfWeek.isWildcard,
          dstIssues,
          nextRuns: runs.map((r) => formatZonedDate(r, effectiveTz)),
        });
      }

      case 'cronvet_convert': {
        const expression = typeof args.expression === 'string' ? args.expression : '';
        const target = typeof args.target === 'string' ? args.target.toLowerCase() : '';
        if (!expression) return toolError('Missing required argument "expression".');
        if (!VALID_CONVERT_TARGETS.includes(target as ConvertTarget)) {
          return toolError(`Unsupported target "${target}". Valid targets: ${VALID_CONVERT_TARGETS.join(', ')}.`);
        }
        const converted = convertCron(expression, target as ConvertTarget);
        return converted.ok ? toolOk(converted) : toolError(converted.error);
      }

      case 'cronvet_window': {
        const dir = resolve(typeof args.dir === 'string' && args.dir ? args.dir : '.');
        const fromStr = typeof args.from === 'string' ? args.from : '';
        const toStr = typeof args.to === 'string' ? args.to : '';
        const start = parseWindowTimestamp(fromStr);
        const end = parseWindowTimestamp(toStr);
        if (!start || !end) return toolError('Valid ISO-8601 "from" and "to" timestamps are required.');
        if (start.getTime() > end.getTime()) return toolError('"from" must be earlier than or equal to "to".');
        const scan = scanDirectory(dir);
        return toolOk(analyzeWindow(scan.jobs, { start, end, timeZone: tz ?? 'UTC' }));
      }

      case 'cronvet_stagger': {
        const dir = resolve(typeof args.dir === 'string' && args.dir ? args.dir : '.');
        const stepMinutes = typeof args.stepMinutes === 'number' ? args.stepMinutes : 7;
        const scan = scanDirectory(dir);
        return toolOk(suggestStaggeredSchedules(scan.jobs, { timeZone: tz, year, stepMinutes }));
      }

      case 'cronvet_budget': {
        const dir = resolve(typeof args.dir === 'string' && args.dir ? args.dir : '.');
        const scan = scanDirectory(dir);
        return toolOk(calculateScheduleBudget(scan.jobs, { timeZone: tz ?? 'UTC', year }));
      }

      case 'cronvet_diff': {
        const dir = resolve(typeof args.dir === 'string' && args.dir ? args.dir : '.');
        const baseRef = typeof args.baseRef === 'string' ? args.baseRef : '';
        if (!baseRef) return toolError('Missing required argument "baseRef".');
        const headRef = typeof args.headRef === 'string' && args.headRef ? args.headRef : undefined;
        return toolOk(diffGitSchedules(dir, { baseRef, headRef, timeZone: tz, year }));
      }

      default:
        return toolError(`Unknown cronvet MCP tool "${name}".`);
    }
  } catch (err) {
    return toolError(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Pure JSON-RPC 2.0 dispatcher for the `cronvet mcp` stdio server.
 * Returns `null` for notifications (requests with no `id`).
 */
export function handleMcpRequest(req: JsonRpcRequest): JsonRpcResponse | null {
  const isNotification = req.id === undefined;
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'cronvet',
          version: pkg.version,
        },
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOLS,
      },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const toolArgs =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    if (!toolName) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Invalid params: missing tool "name".' },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: executeMcpTool(toolName, toolArgs),
    };
  }

  if (isNotification) {
    return null;
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

/**
 * Start the newline-delimited JSON-RPC 2.0 MCP server on stdin/stdout.
 */
export function startMcpServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  return new Promise((resolvePromise) => {
    const rl = createInterface({ input, crlfDelay: Infinity });

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON.' },
        };
        output.write(`${JSON.stringify(errResp)}\n`);
        return;
      }

      if (!parsed || typeof parsed.method !== 'string') {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: parsed?.id ?? null,
          error: { code: -32600, message: 'Invalid Request: missing "method".' },
        };
        output.write(`${JSON.stringify(errResp)}\n`);
        return;
      }

      const response = handleMcpRequest(parsed);
      if (response) {
        output.write(`${JSON.stringify(response)}\n`);
      }
    });

    rl.on('close', () => {
      resolvePromise();
    });
  });
}

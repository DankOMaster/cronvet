import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { handleMcpRequest, MCP_PROTOCOL_VERSION, MCP_TOOLS, startMcpServer } from '../src/index.js';

describe('cronvet MCP server', () => {
  it('handles initialize, ping, notifications, and tools/list', () => {
    const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: 'cronvet' },
    });

    expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'ping' })?.result).toEqual({});

    const list = handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const tools = (list?.result as { tools: typeof MCP_TOOLS }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      'cronvet_check',
      'cronvet_explain',
      'cronvet_convert',
      'cronvet_window',
      'cronvet_stagger',
      'cronvet_budget',
      'cronvet_diff',
    ]);
  });

  it('executes cronvet_explain and cronvet_convert tools via tools/call', () => {
    const explainResp = handleMcpRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'cronvet_explain',
        arguments: { expression: '30 2 * * *', timeZone: 'America/New_York', year: 2026, count: 2 },
      },
    });
    const explainContent = (explainResp?.result as { content: Array<{ text: string }> }).content[0]!.text;
    const explainData = JSON.parse(explainContent);
    expect(explainData.meaning).toBe('At 02:30');
    expect(explainData.dstIssues.length).toBeGreaterThan(0);
    expect(explainData.nextRuns).toHaveLength(2);

    const convertResp = handleMcpRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'cronvet_convert',
        arguments: { expression: '0 9 * * 1-5', target: 'aws-eventbridge' },
      },
    });
    const convertContent = (convertResp?.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(JSON.parse(convertContent).output).toBe('cron(0 9 ? * 2-6 *)');
  });

  it('returns JSON-RPC method-not-found and parse errors over stdio stream', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let captured = '';
    output.on('data', (chunk) => {
      captured += String(chunk);
    });

    const done = startMcpServer(input, output);
    input.write('not json\n');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'unknown/method' })}\n`);
    input.end();
    await done;

    const lines = captured.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0].error.code).toBe(-32700);
    expect(lines[1].id).toBe(99);
    expect(lines[1].error.code).toBe(-32601);
  });
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLAN_MCP_TOOL, handlePlanMcpMessage, parsePlanArguments } from '../src/plan-mcp-server.mjs';

const serverScript = fileURLToPath(new URL('../src/plan-mcp-server.mjs', import.meta.url));

test('parsePlanArguments normalizes step statuses and handles flattened or nested MCP payloads', () => {
  assert.deepEqual(
    parsePlanArguments({
      explanation: 'Initial outline',
      plan: [
        { step: 'Inspect files', status: 'completed' },
        { step: 'Fix bug', status: 'in_progress' },
        { step: 'Run tests', status: 'pending' },
      ],
    }),
    {
      explanation: 'Initial outline',
      steps: [
        { text: 'Inspect files', status: 'done' },
        { text: 'Fix bug', status: 'active' },
        { text: 'Run tests', status: 'pending' },
      ],
    },
  );
  assert.deepEqual(
    parsePlanArguments({
      arguments: {
        plan: [{ step: 'Only nested', status: 'inProgress' }],
      },
    }),
    {
      explanation: null,
      steps: [{ text: 'Only nested', status: 'active' }],
    },
  );
  assert.equal(parsePlanArguments('{"plan":[{"step":"From JSON","status":"done"}]}').steps[0].status, 'done');
  assert.equal(parsePlanArguments({}), null);
  assert.equal(parsePlanArguments('not json'), null);
});

test('handlePlanMcpMessage responds to MCP lifecycle methods and validates update_plan arguments', () => {
  assert.equal(handlePlanMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const init = handlePlanMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  const list = handlePlanMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.deepEqual(list.result.tools.map(tool => tool.name), [PLAN_MCP_TOOL]);
  const ok = handlePlanMcpMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: PLAN_MCP_TOOL, arguments: { plan: [{ step: 'Check code', status: 'in_progress' }] } },
  });
  assert.equal(ok.result.isError, false);
  const bad = handlePlanMcpMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: PLAN_MCP_TOOL, arguments: { wrong: true } },
  });
  assert.equal(bad.result.isError, true);
  const unknown = handlePlanMcpMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'other_tool', arguments: {} } });
  assert.equal(unknown.result.isError, true);
  const missingMethod = handlePlanMcpMessage({ jsonrpc: '2.0', id: 6, method: 'nope' });
  assert.equal(missingMethod.error.code, -32601);
});

test('plan-mcp-server speaks newline-delimited JSON-RPC over stdio and exits cleanly on EOF', async () => {
  const child = spawn(process.execPath, [serverScript], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', line => lines.push(JSON.parse(line)));
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list', params: {} });
  send({ id: 3, method: 'tools/call', params: { name: 'update_plan', arguments: { plan: [{ step: 'Step 1', status: 'completed' }] } } });
  child.stdin.end();
  const [code] = await new Promise(resolve => child.once('close', (...args) => resolve(args)));
  assert.equal(code, 0);
  assert.deepEqual(lines.map(entry => entry.id), [1, 2, 3]);
  assert.equal(lines[1].result.tools[0].name, 'update_plan');
  assert.equal(lines[2].result.isError, false);
});

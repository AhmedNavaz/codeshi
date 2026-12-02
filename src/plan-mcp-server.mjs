import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const PLAN_MCP_SERVER = 'codeshi_plan';
export const PLAN_MCP_TOOL = 'update_plan';

export const UPDATE_PLAN_TOOL = {
  name: PLAN_MCP_TOOL,
  description: 'Update the live task checklist shown to the user while you work. Use this for multi-step tasks to outline short concrete steps, keep at most one step in_progress at a time, and mark steps completed as you finish them.',
  inputSchema: {
    type: 'object',
    properties: {
      explanation: {
        type: 'string',
        description: 'Optional brief note when creating or revising the plan.',
      },
      plan: {
        type: 'array',
        description: 'Ordered list of short task steps.',
        items: {
          type: 'object',
          properties: {
            step: {
              type: 'string',
              description: 'Short description of the step.',
            },
            status: {
              type: 'string',
              enum: ['pending', 'in_progress', 'completed'],
              description: 'Current status of the step.',
            },
          },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['plan'],
    additionalProperties: false,
  },
};

const normalizeStatus = value => {
  const status = String(value || '').trim().toLowerCase();
  if (status === 'completed' || status === 'done') return 'done';
  if (status === 'in_progress' || status === 'inprogress' || status === 'active') return 'active';
  return 'pending';
};

export function parsePlanArguments(input) {
  let args = input;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return null; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const nested = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments : null;
  const list = [args.plan, nested?.plan, args.steps, nested?.steps, args.todos, nested?.todos, args.entries, nested?.entries].find(Array.isArray);
  if (!list) return null;
  const steps = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const text = [entry.step, entry.text, entry.content, entry.title].find(value => typeof value === 'string' && value.trim());
    if (!text) continue;
    steps.push({ text: text.trim().slice(0, 300), status: normalizeStatus(entry.status) });
    if (steps.length >= 50) break;
  }
  if (!steps.length && list.length) return null;
  const explanation = [args.explanation, nested?.explanation].find(value => typeof value === 'string' && value.trim())?.trim() || null;
  return { steps, explanation };
}

export function handlePlanMcpMessage(message) {
  if (!message || typeof message !== 'object' || message.id === undefined) return null;
  const { id, method, params = {} } = message;
  if (method === 'initialize') {
    const protocolVersion = typeof params?.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : '2024-11-05';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'codeshi-plan', version: '1.0.0' },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [UPDATE_PLAN_TOOL] } };
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
  if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
  if (method === 'tools/call') {
    if (params?.name !== PLAN_MCP_TOOL) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Unknown tool: ${params?.name || '(missing)'}` }],
          isError: true,
        },
      };
    }
    const parsed = parsePlanArguments(params.arguments);
    if (!parsed) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: 'Invalid plan: expected a plan array of { step, status } items.' }],
          isError: true,
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: 'Plan updated.' }],
        isError: false,
      },
    };
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(self); }
  catch { return path.resolve(process.argv[1]) === path.resolve(self); }
}

if (isEntrypoint()) {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = payload => process.stdout.write(JSON.stringify(payload) + '\n');
  input.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try { message = JSON.parse(trimmed); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const reply = handlePlanMcpMessage(message);
    if (reply) write(reply);
  });
  input.on('close', () => process.exit(0));
}

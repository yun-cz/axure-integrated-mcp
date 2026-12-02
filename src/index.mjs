// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import { mkdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createDispatcher, fileTools, studioTools, liveOperations, result, toolError } from './dispatch.mjs';
import { callLive, launchLive } from './live.mjs';
import { ensureRp9PreviewTemplate } from './rp9-preview-template.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(process.env.AXURE_MCP_WORKSPACE ?? join(project, 'workspace'));
const desktopEnvironment = { ...process.env };
await mkdir(root, { recursive: true });
process.env.AXURE_WRITE_ROOT = await realpath(root);
process.env.AXURE_STRICT_WRITE_ROOT = '1';
const scratch = join(process.env.AXURE_WRITE_ROOT, '.scratch');
await mkdir(scratch, { recursive: true });
process.env.TEMP = scratch;
process.env.TMP = scratch;
process.env.TMPDIR = scratch;

const require = createRequire(import.meta.url);
const engineDir = dirname(require.resolve('zee-rp/package.json'));
// Populate empty synthesized RP9 HTML preview config so Axure RP 9 native Preview does not throw NRE.
await ensureRp9PreviewTemplate(scratch, engineDir);
const { callCommandTool, listMcpTools, validateInput } = await import(pathToFileURL(join(engineDir, 'scripts', 'mcp-tools.mjs')));

function adaptSchema(schema, target) {
  // The native engine widget selector also uses `target`, so expose it as `widgetTarget`.
  const adapted = JSON.parse(JSON.stringify(schema).replaceAll('"#/properties/target"', '"#/properties/widgetTarget"'));
  const original = adapted.properties.target;
  if (original) adapted.properties.widgetTarget = original;
  adapted.properties.target = { type: 'string', enum: [target] };
  adapted.required = ['target', ...(adapted.required ?? []).map(key => key === 'target' ? 'widgetTarget' : key)];
  return adapted;
}

const tools = listMcpTools().filter(tool => [...fileTools, ...studioTools].includes(tool.name)).map(tool => ({
  ...tool,
  inputSchema: adaptSchema(tool.inputSchema, studioTools.includes(tool.name) ? 'studio' : 'file'),
}));

const str = { type: 'string' };
const customTool = (name, description, mode, properties, required) => ({ name, description, inputSchema: {
  type: 'object', additionalProperties: false, required: ['target', ...required],
  properties: { target: { type: 'string', enum: [mode] }, ...properties },
} });

tools.push(
  customTool('axure_file_checkout', '将现有的 .rp 或 .rplib 复制到工作区，返回可安全编辑的副本。', 'file', { source: str }, ['source']),
  customTool('axure_library', '索引 .rplib 元件库，或将库元件克隆到新的原生文件。', 'file', {
    op: { type: 'string', enum: ['index', 'clone'] }, source: str, path: str, output: str, sourcePage: str, targetPage: str,
    name: str, widget: str, folder: str, limit: { type: 'integer', minimum: 1, maximum: 500 },
  }, ['op', 'source']),
  customTool('axure_live', '用 launch 启动已配置的 RP9。其他操作需要 PID。先查询 status，再读 document 获取目标标识。', 'live', {
    op: { type: 'string', enum: liveOperations }, pid: { type: 'integer', minimum: 1 }, documentId: str, pageId: str, widgetId: str,
    text: str, x: { type: 'number' }, y: { type: 'number' }, path: str,
  }, ['op']),
);

const dispatch = createDispatcher({
  root, engine: callCommandTool, live: callLive,
  launchLive: workRoot => launchLive(workRoot, desktopEnvironment),
  engineDir,
});
const server = new Server({ name: 'axure-integrated-mcp', version: '1.0.0' }, {
  capabilities: { tools: {} },
  instructions: 'Specify target=file, target=studio or target=live. Use prototype_recipe or diagnose_prototype for RP/1 authoring help. Keep file inputs and outputs inside the managed workspace. For live editing, request status and document first. For Studio native merge, preview before apply.',
});
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  try {
    const tool = tools.find(tool => tool.name === name);
    if (!tool) throw toolError('E_UNKNOWN_TOOL', `Unknown tool: ${name}`);
    validateInput(tool.inputSchema, args);
    return await dispatch(name, args);
  } catch (error) {
    return result({ status: 'error', code: error.code ?? 'E_ARGUMENT', message: error.message, ...(error.details ?? {}) }, true);
  }
});
await server.connect(new StdioServerTransport());

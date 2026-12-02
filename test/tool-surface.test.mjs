// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('exposes the zee-rp authoring and Studio tools alongside the RP9 live bridge', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'axure-mcp-surface-'));
  const client = new Client({ name: 'axure-integrated-mcp-surface-test', version: '1.0.0' });
  t.after(async () => {
    await client.close().catch(() => {});
    await rm(workspace, { recursive: true, force: true });
  });

  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.mjs', import.meta.url))],
    env: { ...process.env, AXURE_MCP_WORKSPACE: workspace },
  }));

  const { tools } = await client.listTools();
  assert.equal(tools.length, 29);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  const expected = [
    'prototype_recipe', 'diagnose_prototype', 'runtime_info', 'generate_prototype',
    'generate_from_image', 'revise_prototype', 'sync_prototype', 'axure_open', 'axure_save',
    'studio_stage', 'studio_design', 'studio_media', 'studio_operations', 'axure_live',
  ];

  for (const name of expected) assert.ok(byName.has(name), `Missing tool ${name}`);
  assert.equal(byName.has('rp_command'), false, 'The unrestricted command router must stay private.');
  assert.deepEqual(byName.get('generate_prototype').inputSchema.properties.target.enum, ['file']);
  assert.deepEqual(byName.get('studio_design').inputSchema.properties.target.enum, ['studio']);
  assert.deepEqual(byName.get('axure_live').inputSchema.properties.target.enum, ['live']);
  assert.ok(byName.get('rp_patch').inputSchema.properties.widgetTarget);

  for (const [name, args] of [
    ['prototype_recipe', { recipe: 'list-detail' }],
    ['diagnose_prototype', { mode: 'capabilities', topic: 'summary' }],
    ['runtime_info', {}],
    ['studio_describe', { topic: 'workflow' }],
  ]) {
    const reply = await client.callTool({ name, arguments: { ...args, target: name.startsWith('studio_') ? 'studio' : 'file' } });
    assert.equal(reply.isError, false, `${name} failed: ${JSON.stringify(reply.structuredContent)}`);
  }

  const generated = await client.callTool({
    name: 'generate_prototype',
    arguments: { target: 'file', recipe: 'list-detail', output: 'mcp-generated.rp' },
  });
  assert.equal(generated.isError, false, `generate_prototype failed: ${JSON.stringify(generated.structuredContent)}`);
  await stat(join(workspace, 'mcp-generated.rp'));
});

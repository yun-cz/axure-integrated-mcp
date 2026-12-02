// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createDispatcher } from '../src/dispatch.mjs';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'axure-mcp-routing-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  const source = join(directory, 'source.rp');
  await writeFile(source, 'original');
  const engineCalls = [];
  const liveCalls = [];
  const dispatch = createDispatcher({
    root,
    engine: async (name, args) => {
      engineCalls.push({ name, args });
      return { content: [], structuredContent: { status: 'ok' } };
    },
    live: async (pid, args) => {
      liveCalls.push({ pid, args });
      return args.op === 'status'
        ? { pid, build: '9.0.0.3727', capabilities: ['status', 'document'] }
        : { documentId: 'live-1' };
    },
  });
  return { source, root, dispatch, engineCalls, liveCalls };
}

test('checks out a native file to a separate project work copy', async () => {
  const { dispatch, source, root } = await fixture();
  const result = await dispatch('axure_file_checkout', { target: 'file', source });
  const copyPath = result.structuredContent.path;
  assert.ok(copyPath.startsWith(root));
  await writeFile(copyPath, 'copy edit');
  assert.equal(await readFile(source, 'utf8'), 'original');
});

test('indexes a library without sending an engine session argument', async () => {
  const { dispatch, engineCalls } = await fixture();
  await dispatch('axure_library', { target: 'file', op: 'index', source: 'Default.rplib', limit: 2 });
  assert.equal(engineCalls[0].args.command, 'index-library');
  assert.equal(Object.hasOwn(engineCalls[0].args, 'session'), false);
  assert.deepEqual(engineCalls[0].args.args.slice(1), ['--json', '--limit', '2']);
});

test('requires an explicit mode and refuses writes into the source path', async () => {
  const { dispatch, source, engineCalls } = await fixture();
  const args = { path: source, output: source, op: 'text', widget: 'button', text: 'changed' };
  await assert.rejects(dispatch('rp_patch', args), { code: 'E_TARGET' });
  await assert.rejects(dispatch('rp_patch', { target: 'file', ...args }), { code: 'E_WORKSPACE_PATH' });
  assert.equal(engineCalls.length, 0);
  assert.equal(await readFile(source, 'utf8'), 'original');
});

test('routes a widget patch to a new file and preserves the native selector', async () => {
  const { dispatch, source, root, engineCalls } = await fixture();
  const copy = (await dispatch('axure_file_checkout', { target: 'file', source })).structuredContent.path;
  await dispatch('rp_patch', { target: 'file', path: copy, output: 'updated.rp', op: 'text', widgetTarget: { logicalId: 'quiz/button' }, text: 'changed' });
  assert.equal(engineCalls[0].name, 'rp_patch');
  assert.deepEqual(engineCalls[0].args.target, { logicalId: 'quiz/button' });
  assert.equal(engineCalls[0].args.output, join(root, 'updated.rp'));
  assert.equal(engineCalls[0].args.overwrite, false);
});

test('rejects output under a directory link that leaves the managed workspace', async () => {
  const { dispatch, source, root, engineCalls } = await fixture();
  const copy = (await dispatch('axure_file_checkout', { target: 'file', source })).structuredContent.path;
  await symlink(dirname(source), join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  const args = { target: 'file', path: copy, output: 'redirect/new.rp', op: 'text', widget: 'button', text: 'changed' };
  await assert.rejects(dispatch('rp_patch', args), { code: 'E_WORKSPACE_PATH' });
  assert.equal(engineCalls.length, 0);
});

test('requires a prior hash and revision for writing native changes back to Studio', async () => {
  const { dispatch, root, engineCalls } = await fixture();
  const rpPath = join(root, 'test.rp');
  await writeFile(rpPath, 'mock native file');
  await assert.rejects(dispatch('studio_merge', { target: 'studio', projectDir: root, kind: 'sync_native', mode: 'apply', rpPath }), { code: 'E_PREVIEW_REQUIRED' });
  await dispatch('studio_merge', { target: 'studio', projectDir: root, kind: 'sync_native', mode: 'preview', rpPath });
  assert.equal(engineCalls[0].args.prefer, 'fail');
});

test('checks reported live capabilities with an explicit process and never falls back to a file edit', async () => {
  const { dispatch, liveCalls, engineCalls } = await fixture();
  await assert.rejects(dispatch('axure_live', { target: 'live', pid: 4321, op: 'set_text', documentId: 'live-1', pageId: 'page', widgetId: 'button', text: 'changed' }), { code: 'E_LIVE_UNSUPPORTED' });
  assert.deepEqual(liveCalls, [{ pid: 4321, args: { op: 'status' } }]);
  assert.equal(engineCalls.length, 0);
});

test('routes the added zee-rp authoring tools through the workspace guard', async () => {
  const { dispatch, root, engineCalls } = await fixture();
  const source = join(root, 'home.rp1');
  await writeFile(source, '{"language":"rp/1"}');

  await dispatch('diagnose_prototype', { target: 'file', source: 'home.rp1' });
  assert.equal(engineCalls[0].name, 'diagnose_prototype');
  assert.equal(engineCalls[0].args.source, source);

  await assert.rejects(
    dispatch('diagnose_prototype', { target: 'file', source: join(dirname(root), 'source.rp1') }),
    { code: 'E_WORKSPACE_PATH' },
  );
  assert.equal(engineCalls.length, 1);
});

test('guards image generation inputs and reserves fresh output paths', async () => {
  const { dispatch, root, engineCalls } = await fixture();
  const image = join(root, 'reference.png');
  await writeFile(image, 'image');

  await dispatch('generate_from_image', { target: 'file', image, output: 'from-image.rp' });
  assert.equal(engineCalls[0].args.image, image);
  assert.equal(engineCalls[0].args.output, join(root, 'from-image.rp'));
  await writeFile(join(root, 'from-image.rp'), 'generated');

  await assert.rejects(
    dispatch('generate_from_image', { target: 'file', image, output: 'from-image.rp' }),
    { code: 'E_OUTPUT_EXISTS' },
  );
  assert.equal(engineCalls.length, 1);
});

test('keeps RP/1 source, base project, and template inputs inside the managed workspace', async () => {
  const { dispatch, root, engineCalls } = await fixture();
  const source = join(root, 'home.rp1');
  const baseRp = join(root, 'base.rp');
  const template = join(root, 'template.rp');
  await Promise.all([source, baseRp, template].map(path => writeFile(path, 'fixture')));

  await dispatch('generate_prototype', {
    target: 'file', source: 'home.rp1', baseRp: 'base.rp', template: 'template.rp', output: 'new.rp',
  });
  assert.equal(engineCalls[0].args.source, source);
  assert.equal(engineCalls[0].args.baseRp, baseRp);
  assert.equal(engineCalls[0].args.template, template);

  await assert.rejects(dispatch('generate_prototype', {
    target: 'file', source: join(dirname(root), 'outside.rp1'), output: 'blocked.rp',
  }), { code: 'E_WORKSPACE_PATH' });
  assert.equal(engineCalls.length, 1);
});

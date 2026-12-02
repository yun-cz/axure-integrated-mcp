// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const usage = 'Usage: node scripts/verify-live.mjs <running-bridge-pid> [lexical-quiz.rp1.json]';
const originalText = '提交答案';
const revisedText = '提交并查看反馈';
const operations = ['document', 'open', 'set_text', 'move', 'undo', 'redo', 'save'];

async function hash(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function verify(pid, fixture) {
  const fixturePath = await realpath(resolve(fixture ?? join(repo, 'fixtures', 'lexical-quiz.rp1.json')));
  const fixtureBytes = await readFile(fixturePath);
  const workspace = resolve(process.env.AXURE_MCP_WORKSPACE ?? join(repo, 'workspace'));
  await mkdir(workspace, { recursive: true });
  const work = await mkdtemp(join(await realpath(workspace), 'live-'));
  const projectDir = join(work, 'studio');
  const sourcePath = join(work, 'lexical-quiz.rp1.json');
  const baseRpPath = join(work, 'studio-baseline.rp');
  const baselinePath = `${baseRpPath}.baseline.json`;
  const client = new Client({ name: 'axure-mcp-live-acceptance', version: '1.0.0' });
  let studioOpened = false;

  async function tool(name, target, args) {
    const reply = await client.callTool({ name, arguments: { ...args, target } }, undefined, { timeout: 120_000 });
    const data = reply.structuredContent ?? JSON.parse(reply.content.find(item => item.type === 'text').text);
    assert(!reply.isError && data.ok !== false && data.status !== 'failed', `${name}: ${JSON.stringify(data)}`);
    return data;
  }

  const live = (op, args = {}) => tool('axure_live', 'live', { pid, op, ...args });
  const studio = (name, args) => tool(name, 'studio', { projectDir, ...args });
  const inspect = (path, args) => tool('rp_inspect', 'file', { path, ...args });

  async function interactions(path) {
    const { items } = await inspect(path, { view: 'interactions' });
    return items.flatMap(item => item.interactions.flatMap(event => event.cases
      .flatMap(testCase => testCase.actions.map(action => action.type)))).sort();
  }

  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(repo, 'src', 'index.mjs')],
      cwd: work,
      env: { ...process.env, AXURE_MCP_WORKSPACE: work },
    }));
    const status = await live('status');
    assert.equal(status.pid, pid, 'Unexpected bridge PID.');
    assert.equal(status.build, '9.0.0.3727', 'Unsupported Axure build.');
    assert.equal(status.ready, true, 'Open a clean document in the bridged Axure instance first.');
    assert(operations.every(op => status.capabilities?.includes(op)), 'The bridge lacks a required live operation.');
    assert.equal((await live('document')).dirty, false, 'Use a dedicated Axure window without unsaved edits.');

    await writeFile(sourcePath, fixtureBytes, { flag: 'wx' });
    await studio('studio_open_project', { sourcePath });
    studioOpened = true;
    await studio('studio_export', { format: 'rp', outRpPath: baseRpPath });
    const baselineHash = await hash(baseRpPath);
    const nativeBefore = await interactions(baseRpPath);
    assert(nativeBefore.includes('toggle') && nativeBefore.filter(action => action === 'link').length === 2,
      'Missing the fixture hint or navigation actions.');

    const { path: copyPath } = await tool('axure_file_checkout', 'file', { source: baseRpPath });
    const { path: reopenPath } = await tool('axure_file_checkout', 'file', { source: baseRpPath });
    const expectedPath = await realpath(copyPath);
    assert.equal(await hash(copyPath), baselineHash, 'The checkout differs from the Studio export.');

    async function current() {
      const document = await live('document');
      assert(document.documentId && document.pageId, 'The bridge did not identify the document and active page.');
      assert.equal((await realpath(document.path)).toLowerCase(), expectedPath.toLowerCase(),
        'The live session is no longer editing the verification copy.');
      return document;
    }

    await live('open', { path: copyPath });
    const opened = await current();
    assert.equal(opened.dirty, false, 'The newly opened work file is already dirty.');
    function fixtureWidget(namePrefix) {
      const matches = opened.widgets.filter(widget => widget.name?.startsWith(namePrefix) && !widget.locked);
      assert.equal(matches.length, 1, `Expected one unlocked ${namePrefix} fixture widget on the active page.`);
      assert(matches[0].widgetId, `The ${namePrefix} fixture widget has no identity.`);
      return matches[0];
    }

    const submit = fixtureWidget('btn-submit-');
    const hint = fixtureWidget('txt-hint-');
    assert.equal(submit.text, originalText);
    const { documentId, pageId } = opened;
    const { x, y } = hint;
    assert(Number.isFinite(x) && Number.isFinite(y), 'The hint widget has no usable position.');

    async function expectWidgets(text, expectedX, expectedY, expectedDocumentId) {
      const document = await current();
      if (expectedDocumentId) assert.equal(document.documentId, expectedDocumentId, 'The active document changed.');
      const currentSubmit = document.widgets.find(widget => widget.widgetId === submit.widgetId);
      const currentHint = document.widgets.find(widget => widget.widgetId === hint.widgetId);
      assert(currentSubmit && currentHint, 'A fixture widget identity changed.');
      assert.equal(currentSubmit.text, text);
      assert.equal(currentHint.x, expectedX);
      assert.equal(currentHint.y, expectedY);
      return document;
    }

    await live('set_text', { documentId, pageId, widgetId: submit.widgetId, text: revisedText });
    await expectWidgets(revisedText, x, y, documentId);
    await live('move', { documentId, pageId, widgetId: hint.widgetId, x: x + 11, y: y + 7 });
    await expectWidgets(revisedText, x + 11, y + 7, documentId);
    await live('undo', { documentId });
    await expectWidgets(revisedText, x, y, documentId);
    await live('undo', { documentId });
    await expectWidgets(originalText, x, y, documentId);
    await live('redo', { documentId });
    await expectWidgets(revisedText, x, y, documentId);
    await live('redo', { documentId });
    await expectWidgets(revisedText, x + 11, y + 7, documentId);
    await live('save', { documentId });
    assert.equal((await current()).dirty, false, 'Axure still reports unsaved changes.');
    assert.notEqual(await hash(copyPath), baselineHash, 'The work file was unchanged after the desktop save.');
    assert.equal(await hash(baseRpPath), baselineHash, 'The Studio export baseline was changed.');
    assert.deepEqual(await interactions(copyPath), nativeBefore, 'Native interaction action types changed after save.');
    async function savedWidget(name) {
      const located = await inspect(copyPath, { view: 'locate', page: opened.pageName, query: name });
      const match = located.candidates.find(candidate => candidate.name === name);
      assert(match, `The widget ${name} was not found on disk.`);
      return inspect(copyPath, { view: 'widget', record: match.record, id: match.id });
    }
    const [savedSubmit, savedHint] = await Promise.all([savedWidget(submit.name), savedWidget(hint.name)]);
    assert.equal(savedSubmit.text, revisedText, 'The desktop text change was not saved to the work file.');
    assert.equal(savedHint.geometry.x, x + 11, 'The horizontal position was not saved to the work file.');
    assert.equal(savedHint.geometry.y, y + 7, 'The vertical position was not saved to the work file.');

    await live('open', { path: reopenPath });
    assert.equal((await realpath((await live('document')).path)).toLowerCase(), (await realpath(reopenPath)).toLowerCase(),
      'Axure did not switch away from the edited file.');
    await live('open', { path: copyPath });
    await expectWidgets(revisedText, x + 11, y + 7);

    const merge = { kind: 'sync_native', rpPath: copyPath, baseRpPath, baselinePath, prefer: 'fail' };
    const preview = await studio('studio_merge', { ...merge, mode: 'preview' });
    assert.equal(preview.applied, false, 'The Studio sync preview made changes.');
    assert.equal(preview.conflicts.length, 0, `Studio sync conflicts: ${JSON.stringify(preview.conflicts)}`);
    assert(preview.commands.some(command => JSON.stringify(command).includes(revisedText)),
      'Studio sync did not detect the desktop text edit.');
    const applied = await studio('studio_merge', {
      ...merge, mode: 'apply', baseRevision: preview.revision, previewHash: preview.previewHash,
      idempotencyKey: 'verify-live-studio-sync',
    });
    assert.equal(applied.applied, true, 'Studio did not apply the previewed edits.');
    const studioSubmit = await studio('studio_inspect', { view: 'nodes', pageId: 'quiz', nodeId: 'submit' });
    assert(JSON.stringify(studioSubmit).includes(revisedText), 'Studio did not retain the button text edit.');
    assert.equal(await hash(baseRpPath), baselineHash, 'Studio sync changed the source export.');

    const reportPath = join(work, 'live-acceptance.json');
    const report = {
      pid, build: status.build, copyPath, sourceExportPreserved: true, buttonText: revisedText,
      hintPosition: { x: x + 11, y: y + 7 }, undoRedo: true, savedAndReopened: true,
      nativeActionTypes: nativeBefore, studioTextSync: true, reportPath,
    };
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    throw new Error(`${error.message}\nVerification workspace: ${work}`, { cause: error });
  } finally {
    try {
      if (studioOpened) await studio('studio_open_project', { action: 'close' });
    } finally {
      await client.close();
    }
  }
}

const [pidArg, fixture, ...extra] = process.argv.slice(2);
if (pidArg === '--help' && !fixture) {
  console.log(usage);
} else if (!/^[1-9]\d*$/.test(pidArg ?? '') || Number(pidArg) > 0xffffffff || extra.length) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    await verify(Number(pidArg), fixture);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const engineDir = dirname(require.resolve('zee-rp/package.json'));
const { readRecords } = await import(pathToFileURL(join(engineDir, 'scripts', 'rp-records.mjs')));
const { parsePayload, field } = await import(pathToFileURL(join(engineDir, 'scripts', 'parse-payload.mjs')));
const work = await mkdtemp(join(tmpdir(), 'axure-mcp-acceptance-'));
const spec = JSON.parse(await readFile(join(repo, 'fixtures', 'lexical-quiz.rp1.json'), 'utf8'));
const steps = JSON.parse(await readFile(join(repo, 'fixtures', 'lexical-quiz.steps.json'), 'utf8'));
const entry = join(repo, 'src', 'index.mjs');
const child = spawn(process.execPath, [entry], {
  cwd: work,
  windowsHide: true,
  env: { ...process.env, AXURE_MCP_WORKSPACE: work, AXURE_WRITE_ROOT: work },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const pending = new Map();
let requestId = 0;
let stopped;
const lines = createInterface({ input: child.stdout });
lines.on('line', line => {
  const result = JSON.parse(line);
  const request = pending.get(result.id);
  if (!request) return;
  pending.delete(result.id);
  clearTimeout(request.timer);
  if (result.error) request.reject(new Error(JSON.stringify(result.error)));
  else request.resolve(result.result);
});
function stop(error) {
  stopped = error;
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.reject(error);
  }
  pending.clear();
}
child.on('error', stop);
child.stdin.on('error', stop);
child.on('exit', (code, signal) => stop(new Error(`MCP process stopped (${code ?? signal}).`)));

function ask(method, params) {
  if (stopped) return Promise.reject(stopped);
  const id = ++requestId;
  return new Promise((resolveRequest, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP timeout: ${method}/${params.name ?? id}`));
    }, 120_000);
    pending.set(id, { resolve: resolveRequest, reject, timer });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params, id })}\n`);
  });
}

async function tool(name, target, args) {
  const params = { name, arguments: { ...args, target } };
  const result = await ask('tools/call', params);
  const data = result.structuredContent ?? JSON.parse(result.content.find(x => x.type === 'text').text);
  assert(!result.isError, `${name}: ${JSON.stringify(data)}`);
  return data;
}

async function fileHash(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function assertRp9PreviewConfigReady(path) {
  const records = readRecords(await readFile(path));
  const record = records.find(item => item.className === 'Axure:HtmlPrototypeGeneratorConfiguration');
  assert(record, `Missing HtmlPrototypeGeneratorConfiguration in ${path}`);
  const body = parsePayload(record).objects.get(1).body;
  assert(body.entries.length >= 22, `Incomplete HtmlPrototypeGeneratorConfiguration (${body.entries.length}) in ${path}`);
  assert.equal(field(body, 'destination-folder')?.text, '');
  assert.equal(field(body, 'generate-all-pages')?.text, 'True');
}

async function verifyRoundtrip(sourcePath) {
  const projectDir = join(work, 'studio');
  const baselineRp = join(work, 'studio-baseline.rp');
  const roundtripTitle = '词法分析 · 原型回填';
  await tool('studio_open_project', 'studio', { projectDir, sourcePath });
  try {
    await tool('studio_export', 'studio', { projectDir, format: 'rp', outRpPath: baselineRp });
    await assertRp9PreviewConfigReady(baselineRp);
    const baselineHash = await fileHash(baselineRp);
    const baselinePath = `${baselineRp}.baseline.json`;
    assert((await stat(baselinePath)).isFile());
    const sync = { projectDir, kind: 'sync_native', baseRpPath: baselineRp, baselinePath, prefer: 'fail' };

    async function patchAndPreview(output, text) {
      await tool('rp_patch', 'file', { path: baselineRp, output, edits: [
        { op: 'text', target: { logicalId: 'quiz/title' }, text },
      ] });
      const input = { ...sync, rpPath: output };
      const preview = await tool('studio_merge', 'studio', { ...input, mode: 'preview' });
      assert.equal(preview.applied, false);
      return { input, preview };
    }

    const first = await patchAndPreview(join(work, 'studio-edited.rp'), roundtripTitle);
    assert.equal(first.preview.conflicts.length, 0);
    assert(first.preview.commands.some(command => JSON.stringify(command).includes(roundtripTitle)));
    assert(first.preview.previewHash);
    const result = await tool('studio_merge', 'studio', {
      ...first.input, mode: 'apply', previewHash: first.preview.previewHash,
      baseRevision: first.preview.revision, idempotencyKey: 'verify-native-roundtrip',
    });
    assert.equal(result.applied, true);

    const conflicting = await patchAndPreview(join(work, 'studio-conflicting.rp'), '词法分析 · 桌面另一稿');
    assert.equal(conflicting.preview.conflicts.length, 1);
    assert.equal(await fileHash(baselineRp), baselineHash, 'The Studio export baseline .rp changed.');
    const current = await tool('studio_inspect', 'studio', { projectDir, view: 'nodes', pageId: 'quiz', nodeId: 'title' });
    assert(JSON.stringify(current).includes(roundtripTitle), 'Studio did not retain the accepted edit.');
    return { baselineRp, applied: true, conflicts: conflicting.preview.conflicts.length };
  } finally {
    await tool('studio_open_project', 'studio', { action: 'close', projectDir });
  }
}

try {
  await ask('initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'axure-mcp-offline-acceptance', version: '1.0.0' },
  });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

  const original = join(work, 'lexical-quiz.rp');
  const revised = join(work, 'lexical-quiz-reviewed.rp');
  const revisedTitle = '词法分析 · 随堂挑战';
  const generated = await tool('generate_prototype', 'file', { spec, output: original, cwd: work, includeImage: false });
  await assertRp9PreviewConfigReady(original);
  const originalHash = await fileHash(original);
  const edit = await tool('revise_prototype', 'file', {
    source: generated.source, rp: original, output: revised, operations: [
      { target: 'quiz/title', property: 'text', value: revisedTitle },
      { target: 'quiz/toggleHint', property: 'w', value: 208 },
    ],
  });
  assert.equal(await fileHash(original), originalHash, 'The source .rp changed.');
  assert.notEqual(await fileHash(revised), originalHash, 'The revised .rp has no edits.');

  const located = await tool('rp_inspect', 'file', { view: 'locate', path: revised, query: 'title', page: '词法分析闯关' });
  const title = located.candidates.find(widget => widget.name.startsWith('txt-title'));
  assert(title, `Title not found in the native file: ${JSON.stringify(located)}`);
  const inspected = await tool('rp_inspect', 'file', {
    view: 'widget', path: revised, record: title.record, id: title.id,
  });
  assert.equal(inspected.text, revisedTitle, 'Revised title not found in the native file.');

  const native = await tool('rp_inspect', 'file', { view: 'interactions', path: revised });
  const actions = native.items.flatMap(item => item.interactions.flatMap(event => event.cases.flatMap(testCase => testCase.actions)));
  assert(actions.some(action => action.type === 'hide'), 'Native page-load hide was missing.');
  assert(actions.some(action => action.type === 'toggle'), 'Native hint toggle was missing.');
  assert.equal(actions.filter(action => action.type === 'link').length, 2, 'Missing native navigation.');

  const browser = await tool('verify_prototype', 'file', {
    rp: revised, source: edit.source, engine: 'studio-html', page: 'quiz', steps,
  });
  assert.equal(browser.evidence, 'studio-html-cdp');
  assert.equal(browser.passed, steps.length);
  assert.equal(browser.verification.behaviorVerified, true);
  const studio = await verifyRoundtrip(edit.source);

  const report = {
    server: 'axure-integrated-mcp',
    sourcePreserved: true,
    native: { file: revised, bytes: (await stat(revised)).size, revisedTitle, actions: actions.map(action => action.type) },
    browser: { evidence: browser.evidence, passed: browser.passed, total: browser.total },
    studio,
  };
  const reportPath = join(work, 'acceptance.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ...report, report: reportPath }, null, 2));
} finally {
  child.stdin.end();
  const cleanup = setTimeout(() => child.kill(), 3000);
  cleanup.unref();
  child.once('close', () => clearTimeout(cleanup));
}

// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDispatcher } from '../src/dispatch.mjs';
import { normalizeEngineFileError } from '../src/rp-inspect-ext.mjs';

const require = createRequire(import.meta.url);
const engineDir = dirname(require.resolve('zee-rp/package.json'));
const { callCommandTool } = await import(pathToFileURL(join(engineDir, 'scripts', 'mcp-tools.mjs')));
const { synthesizeBlankProject } = await import(pathToFileURL(join(engineDir, 'scripts', 'blank-synthesizer.mjs')));
const { writeNativeScene } = await import(pathToFileURL(join(engineDir, 'scripts', 'native-scene.mjs')));
const { createGlobalVariable } = await import(pathToFileURL(join(engineDir, 'scripts', 'create-global-variable.mjs')));
const { addInteractions } = await import(pathToFileURL(join(engineDir, 'scripts', 'ix-actions.mjs')));
const { readRecords, encodeRecord, replaceRecord } = await import(pathToFileURL(join(engineDir, 'scripts', 'rp-records.mjs')));
const { parsePayload, encodePayload, field } = await import(pathToFileURL(join(engineDir, 'scripts', 'parse-payload.mjs')));

async function buildThreeBranchRp(outPath) {
  let buf = synthesizeBlankProject({ version: 9, pageName: '词法分析闯关' });
  buf = createGlobalVariable(buf, 'answer', 'empty').file;
  const rect = (name, x, y, width, height) => ({
    itemType: 1, type: 0, name, rect: { location: { x, y }, size: { width, height } },
  });
  buf = writeNativeScene(buf, {
    scene: {
      items: [
        rect('btn-submit', 20, 20, 160, 42),
        rect('txt-feedback', 20, 80, 300, 36),
        rect('inp-code', 20, 130, 220, 36),
      ],
    },
  });
  buf = addInteractions(buf, 'btn-submit', [{
    event: 'OnClick',
    cases: [
      {
        description: '未作答提示',
        isNewIfGroup: true,
        when: { op: '==', left: { variable: 'answer' }, right: { value: 'empty' } },
        actions: [{ type: 'set-text', target: 'txt-feedback', text: '请先作答' }],
      },
      {
        description: '选错提示',
        isNewIfGroup: false,
        when: { op: '==', left: { variable: 'answer' }, right: { value: 'choose_bad' } },
        actions: [{ type: 'set-text', target: 'txt-feedback', text: '>= 不能被拆开' }],
      },
      {
        description: '组合条件',
        isNewIfGroup: false,
        when: {
          op: '&&',
          left: { op: '!=', left: { variable: 'answer' }, right: { value: 'empty' } },
          right: { op: '==', left: { widget: 'inp-code', fn: 'GetWidgetText' }, right: { value: 'ok' } },
        },
        actions: [{ type: 'set-text', target: 'txt-feedback', text: '通过组合校验' }],
      },
      {
        description: '白名单校验',
        isNewIfGroup: false,
        when: {
          op: '==',
          left: { fn: 'IsValueOneOf', args: [{ variable: 'answer' }, { array: ['a', 'b'] }] },
          right: { value: 'true' },
        },
        actions: [{ type: 'set-text', target: 'txt-feedback', text: '命中枚举' }],
      },
      {
        description: '兜底跳转',
        isNewIfGroup: false,
        actions: [{ type: 'link', url: 'https://example.com/feedback' }],
      },
    ],
  }]).file;
  await writeFile(outPath, buf);
}

test('rp_inspect decodes branch conditions across interactions, widget, and interaction-lint views', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axure-mcp-cond-'));
  const prevRoot = process.env.AXURE_WRITE_ROOT;
  const prevStrict = process.env.AXURE_STRICT_WRITE_ROOT;
  try {
    process.env.AXURE_WRITE_ROOT = root;
    process.env.AXURE_STRICT_WRITE_ROOT = '1';
    const rpPath = join(root, 'three-branches.rp');
    await buildThreeBranchRp(rpPath);

    const dispatch = createDispatcher({ root, engine: callCommandTool, engineDir });

    const ixRes = await dispatch('rp_inspect', { target: 'file', path: rpPath, view: 'interactions' });
    assert.equal(ixRes.isError ?? false, false);
    const submit = ixRes.structuredContent.items.find(item => item.name === 'btn-submit');
    assert.ok(submit);
    const cases = submit.interactions[0].cases;
    assert.equal(cases.length, 5);

    assert.equal(cases[0].hasCondition, true);
    assert.ok(cases[0].conditionHash);
    assert.equal(cases[0].conditionStatus, 'parsed');
    assert.equal(cases[0].conditionExpression, 'answer == "empty"');
    assert.deepEqual(cases[0].conditionPredicate, {
      kind: 'binary',
      op: '==',
      left: { kind: 'variable', name: 'answer' },
      right: { kind: 'literal', valueType: 'string', value: 'empty' },
    });

    assert.equal(cases[1].conditionStatus, 'parsed');
    assert.equal(cases[1].conditionExpression, 'answer == "choose_bad"');
    assert.notEqual(cases[1].conditionHash, cases[0].conditionHash);

    assert.equal(cases[2].conditionStatus, 'parsed');
    assert.equal(cases[2].conditionExpression, 'answer != "empty" && GetWidgetText(@inp-code) == "ok"');
    assert.equal(cases[2].conditionPredicate.op, '&&');

    assert.equal(cases[3].conditionStatus, 'parsed');
    assert.equal(cases[3].conditionExpression, 'IsValueOneOf(answer, ["a", "b"]) == "true"');

    assert.equal(cases[4].hasCondition, false);
    assert.equal(cases[4].conditionHash, null);
    assert.equal(cases[4].conditionStatus, 'none');
    assert.equal(cases[4].conditionExpression, null);
    assert.equal(cases[4].conditionPredicate, null);

    assert.ok(ixRes.structuredContent.human.some(line => line.includes('[if answer == "empty"]')));
    assert.ok(ixRes.structuredContent.human.some(line => line.includes('[if answer == "choose_bad"]')));

    // Widget view carries decoded conditions too.
    const widgetRes = await dispatch('rp_inspect', { target: 'file', path: rpPath, view: 'widget', widgetTarget: { name: 'btn-submit' } });
    const widgetCases = widgetRes.structuredContent.interactions.tree[0].cases;
    assert.equal(widgetCases[0].conditionExpression, 'answer == "empty"');
    assert.equal(widgetCases[4].conditionStatus, 'none');

    // interaction-lint view attaches decoded conditions onto group cases.
    const lintRes = await dispatch('rp_inspect', { target: 'file', path: rpPath, view: 'interaction-lint' });
    const lintCases = lintRes.structuredContent.events[0].groups[0].cases;
    assert.equal(lintCases[0].conditionExpression, 'answer == "empty"');
    assert.equal(lintCases[1].conditionExpression, 'answer == "choose_bad"');
    assert.equal(lintCases[4].conditionStatus, 'none');
  } finally {
    if (prevRoot === undefined) delete process.env.AXURE_WRITE_ROOT; else process.env.AXURE_WRITE_ROOT = prevRoot;
    if (prevStrict === undefined) delete process.env.AXURE_STRICT_WRITE_ROOT; else process.env.AXURE_STRICT_WRITE_ROOT = prevStrict;
    await rm(root, { recursive: true, force: true });
  }
});

test('rp_inspect degrades gracefully with conditionStatus=unsupported while keeping conditionHash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axure-mcp-cond-unknown-'));
  const prevRoot = process.env.AXURE_WRITE_ROOT;
  const prevStrict = process.env.AXURE_STRICT_WRITE_ROOT;
  try {
    process.env.AXURE_WRITE_ROOT = root;
    process.env.AXURE_STRICT_WRITE_ROOT = '1';
    const rpPath = join(root, 'unknown-cond.rp');
    await buildThreeBranchRp(rpPath);

    // Mutate Case 1's root Condition expression class name to an unknown Axure expression class.
    const buf = await readFile(rpPath);
    const records = readRecords(buf);
    const pageRec = records.find(r => r.className === 'Axure:Page');
    const graph = parsePayload(pageRec);
    const strings = [...pageRec.strings];
    const unknownIdx = strings.push('Axure:Expr:FutureCustomExpr');
    const kase = [...graph.objects.values()].find(o => o.className === 'Axure:InteractionCase' && field(o.body, 'Description')?.text === '未作答提示');
    const condObj = graph.objects.get(field(kase.body, 'Condition').value);
    condObj.classIndex = unknownIdx;
    const mutated = replaceRecord(buf, pageRec, encodeRecord(pageRec, strings, encodePayload(graph.roots)));
    await writeFile(rpPath, mutated);

    const dispatch = createDispatcher({ root, engine: callCommandTool, engineDir });
    const res = await dispatch('rp_inspect', { target: 'file', path: rpPath, view: 'interactions' });
    const firstCase = res.structuredContent.items[0].interactions[0].cases[0];
    assert.equal(firstCase.hasCondition, true);
    assert.ok(firstCase.conditionHash);
    assert.equal(firstCase.conditionStatus, 'unsupported');
    assert.equal(firstCase.conditionExpression, null);
    assert.deepEqual(firstCase.conditionPredicate, { kind: 'unsupported', className: 'Axure:Expr:FutureCustomExpr' });
  } finally {
    if (prevRoot === undefined) delete process.env.AXURE_WRITE_ROOT; else process.env.AXURE_WRITE_ROOT = prevRoot;
    if (prevStrict === undefined) delete process.env.AXURE_STRICT_WRITE_ROOT; else process.env.AXURE_STRICT_WRITE_ROOT = prevStrict;
    await rm(root, { recursive: true, force: true });
  }
});

test('classifies legacy ZIP RP7/8, unsupported RP10, and corrupt .rp files separately from parameter errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axure-mcp-format-'));
  const prevRoot = process.env.AXURE_WRITE_ROOT;
  const prevStrict = process.env.AXURE_STRICT_WRITE_ROOT;
  try {
    process.env.AXURE_WRITE_ROOT = root;
    process.env.AXURE_STRICT_WRITE_ROOT = '1';
    const dispatch = createDispatcher({ root, engine: callCommandTool, engineDir });

    // Legacy ZIP container (Axure RP 7)
    const legacyZip = join(root, 'GettingStarted.rp');
    await writeFile(legacyZip, Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
      Buffer.from('dummy-header-7.0.0.3159.version-payload'),
    ]));
    await assert.rejects(
      dispatch('rp_inspect', { target: 'file', path: legacyZip, view: 'overview' }),
      err => {
        assert.equal(err.code, 'E_UNSUPPORTED_RP_FORMAT');
        assert.match(err.message, /ZIP/);
        assert.match(err.message, /7\.0\.0\.3159/);
        assert.equal(err.details.detectedFormat, 'legacy-zip');
        assert.equal(err.details.detectedVersion, '7.0.0.3159');
        return true;
      }
    );

    // Unsupported native version (RP 10)
    const rp10 = join(root, 'legacy-rp10.rp');
    await writeFile(rp10, Buffer.from([0xac, 0xef, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00]));
    await assert.rejects(
      dispatch('rp_inspect', { target: 'file', path: rp10, view: 'overview' }),
      err => {
        assert.equal(err.code, 'E_UNSUPPORTED_RP_VERSION');
        assert.match(err.message, /RP 10/);
        assert.equal(err.details.detectedVersion, 10);
        return true;
      }
    );

    // Plain-text corrupt .rp
    const corrupt = join(root, 'corrupt.rp');
    await writeFile(corrupt, 'not an Axure prototype', 'utf8');
    await assert.rejects(
      dispatch('rp_inspect', { target: 'file', path: corrupt, view: 'overview' }),
      err => {
        assert.equal(err.code, 'E_FILE_CORRUPT');
        assert.equal(err.details.stage, 'file-parse');
        assert.doesNotMatch(err.message, /工具参数未通过校验/);
        return true;
      }
    );

    // Valid RP9 header with corrupt internal LZ4 manifest triggers post-engine normalization
    const truncated = join(root, 'truncated-lz4.rp');
    await writeFile(truncated, Buffer.from([0xac, 0xef, 0x09, 0x00, 0x10, 0x00, 0x00, 0x00, 0x01, 0xff, 0xff]));
    const truncRes = await dispatch('rp_inspect', { target: 'file', path: truncated, view: 'overview' });
    assert.equal(truncRes.isError, true);
    assert.equal(truncRes.structuredContent.code, 'E_FILE_CORRUPT');
    assert.equal(truncRes.structuredContent.stage, 'file-parse');
    assert.doesNotMatch(truncRes.structuredContent.message, /工具参数未通过校验/);

    // Subsequent valid .rp still reads cleanly
    const valid = join(root, 'valid.rp');
    await writeFile(valid, synthesizeBlankProject({ version: 9, pageName: '正常页' }));
    const okRes = await dispatch('rp_inspect', { target: 'file', path: valid, view: 'overview' });
    assert.equal(okRes.isError ?? false, false);
    assert.equal(okRes.structuredContent.pages[0].name, '正常页');

    // Genuine parameter error must remain E_TOOL_INPUT untouched
    const paramErr = normalizeEngineFileError({
      isError: true,
      structuredContent: { status: 'error', code: 'E_TOOL_INPUT', message: 'arguments.path 必须是 string' },
      content: [{ type: 'text', text: '{}' }],
    });
    assert.equal(paramErr.structuredContent.code, 'E_TOOL_INPUT');
  } finally {
    if (prevRoot === undefined) delete process.env.AXURE_WRITE_ROOT; else process.env.AXURE_WRITE_ROOT = prevRoot;
    if (prevStrict === undefined) delete process.env.AXURE_STRICT_WRITE_ROOT; else process.env.AXURE_STRICT_WRITE_ROOT = prevStrict;
    await rm(root, { recursive: true, force: true });
  }
});

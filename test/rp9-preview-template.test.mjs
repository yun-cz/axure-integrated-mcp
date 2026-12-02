// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureRp9PreviewTemplate, patchRp9HtmlPreviewConfig } from '../src/rp9-preview-template.mjs';

const require = createRequire(import.meta.url);
const engineDir = dirname(require.resolve('zee-rp/package.json'));
const { synthesizeBlankProject } = await import(pathToFileURL(join(engineDir, 'scripts', 'blank-synthesizer.mjs')));
const { readRecords } = await import(pathToFileURL(join(engineDir, 'scripts', 'rp-records.mjs')));
const { parsePayload, field } = await import(pathToFileURL(join(engineDir, 'scripts', 'parse-payload.mjs')));
const { readRp } = await import(pathToFileURL(join(engineDir, 'scripts', 'rp-read.mjs')));

test('populates empty RP9 HtmlPrototypeGeneratorConfiguration cleanly and idempotently', async () => {
  const blank = synthesizeBlankProject({ version: 9, pageName: 'Page 1' });
  const { buffer: patched, patched: changed } = await patchRp9HtmlPreviewConfig(blank, engineDir);
  assert.equal(changed, true);

  const summary = readRp(patched);
  assert.equal(summary.version, 9);
  assert.equal(summary.records.unparseable, 0);
  for (const key of ['widgets', 'danglingRefs', 'sentinelSlotsNonZero', 'problems']) {
    assert.equal(summary.counts[key], 0);
  }

  const records = readRecords(patched);
  const configRecord = records.find(r => r.className === 'Axure:HtmlPrototypeGeneratorConfiguration');
  assert.ok(configRecord);
  const configGraph = parsePayload(configRecord);
  const body = configGraph.objects.get(1).body;
  assert.equal(body.entries.length, 22);
  assert.equal(field(body, 'destination-folder').text, '');
  assert.equal(field(body, 'generate-all-pages').text, 'True');
  assert.equal(field(body, 'OptimizePngLevel').value, 2);

  // Annotation property mappings match the document's own generated PropertyName UUIDs.
  const docGraph = parsePayload(records.find(r => r.className === 'Axure:DesignDocument'));
  const noteObj = [...docGraph.objects.values()].find(o => o.className === 'Axure:PropertyName' && field(o.body, 'name')?.text === 'Note');
  const noteId = field(noteObj.body, 'property-name-id').text;
  assert.equal(field(field(body, 'annotation-property-name-id-to-name-text'), noteId).text, 'Note');

  // Second pass must be a no-op.
  const second = await patchRp9HtmlPreviewConfig(patched, engineDir);
  assert.equal(second.patched, false);
  assert.deepEqual(second.buffer, patched);
});

test('leaves RP11 synthesized projects untouched', async () => {
  const blank11 = synthesizeBlankProject({ version: 11, pageName: 'Page 1' });
  const result = await patchRp9HtmlPreviewConfig(blank11, engineDir);
  assert.equal(result.patched, false);
  assert.equal(result.buffer, blank11);
});

test('materializes, reuses, and respects explicit AXURE_BLANK_TEMPLATE_RP9 overrides', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'axure-mcp-preview-tpl-'));
  const prevRp9 = process.env.AXURE_BLANK_TEMPLATE_RP9;
  const prevAny = process.env.AXURE_BLANK_TEMPLATE;
  try {
    delete process.env.AXURE_BLANK_TEMPLATE_RP9;
    delete process.env.AXURE_BLANK_TEMPLATE;

    const first = await ensureRp9PreviewTemplate(scratch, engineDir);
    if (first.active) {
      assert.equal(first.reused, false);
      assert.equal(process.env.AXURE_BLANK_TEMPLATE_RP9, first.path);
      const bytes = await readFile(first.path);
      assert.equal(readRp(bytes).counts.problems, 0);

      // Re-running without env should reuse the cached template file.
      delete process.env.AXURE_BLANK_TEMPLATE_RP9;
      const second = await ensureRp9PreviewTemplate(scratch, engineDir);
      assert.equal(second.active, true);
      assert.equal(second.reused, true);
      assert.equal(second.path, first.path);
    }

    // Explicit env override is always respected.
    process.env.AXURE_BLANK_TEMPLATE_RP9 = join(scratch, 'custom-user-template.rp');
    const skipped = await ensureRp9PreviewTemplate(scratch, engineDir);
    assert.deepEqual(skipped, { active: false, reason: 'env' });
  } finally {
    if (prevRp9 === undefined) delete process.env.AXURE_BLANK_TEMPLATE_RP9;
    else process.env.AXURE_BLANK_TEMPLATE_RP9 = prevRp9;
    if (prevAny === undefined) delete process.env.AXURE_BLANK_TEMPLATE;
    else process.env.AXURE_BLANK_TEMPLATE = prevAny;
    await rm(scratch, { recursive: true, force: true });
  }
});

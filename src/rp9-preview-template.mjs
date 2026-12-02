// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const RP_MAGIC0 = 0xac;
const RP_MAGIC1 = 0xef;
const HTML_CONFIG_CLASS = 'Axure:HtmlPrototypeGeneratorConfiguration';

async function loadEngineModules(engineDir) {
  const fromEngine = (...parts) => import(pathToFileURL(join(engineDir, ...parts)));
  const [records, payload, blankTemplate, blankSynthesizer] = await Promise.all([
    fromEngine('scripts', 'rp-records.mjs'),
    fromEngine('scripts', 'parse-payload.mjs'),
    fromEngine('scripts', 'blank-template.mjs'),
    fromEngine('scripts', 'blank-synthesizer.mjs'),
  ]);
  return { ...records, ...payload, ...blankTemplate, ...blankSynthesizer };
}

function isRp9Buffer(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 8
    && buffer[0] === RP_MAGIC0
    && buffer[1] === RP_MAGIC1
    && buffer.readUInt16LE(2) === 9;
}

function readAnnotationPropertyIds(records, parsePayload, field) {
  const docRecord = records.find(record => record.className === 'Axure:DesignDocument');
  if (!docRecord) return {};
  const graph = parsePayload(docRecord);
  const ids = {};
  for (const object of graph.objects.values()) {
    if (object.className !== 'Axure:PropertyName') continue;
    const name = field(object.body, 'name')?.text;
    const id = field(object.body, 'property-name-id')?.text;
    if (name && id) ids[name] = id;
  }
  return ids;
}

function buildHtmlPreviewConfigEntries(strings, propertyIds) {
  const textIndex = new Map(strings.map((value, index) => [value, index + 1]));
  const str = value => {
    if (!textIndex.has(value)) textIndex.set(value, strings.push(value));
    return { tag: 8, value: textIndex.get(value) };
  };
  const bool = value => ({ tag: 0x19, value });
  const int = value => ({ tag: 5, value });
  const list = (items = []) => ({ tag: 2, items });
  const dict = (entries = []) => ({ tag: 1, entries });
  const obj = map => dict(Object.entries(map).map(([k, v]) => [str(k), v]));

  const noteId = propertyIds.Note;
  const overviewId = propertyIds['Page Overview'];

  const annotationItems = [
    ...(noteId ? [obj({ 'element-type': str('PropertyNameId'), 'property-name-id': str(noteId), selected: str('True') })] : []),
    obj({ 'element-type': str('String'), 'element-string': str('Widget Text'), selected: str('True') }),
    obj({ 'element-type': str('String'), 'element-string': str('Interactions'), selected: str('True') }),
  ];
  const notesItems = overviewId
    ? [obj({ 'element-type': str('PropertyNameId'), 'property-name-id': str(overviewId), selected: str('True') })]
    : [];

  return Object.entries({
    'destination-folder': str(''),
    'show-notes': str('True'),
    'show-notes-names': str('False'),
    'show-annotations': str('True'),
    'use-labels': str('False'),
    'annotation-property-names': list(annotationItems),
    'notes-property-names': list(notesItems),
    'annotation-property-name-id-to-name-text': noteId ? dict([[str(noteId), str('Note')]]) : dict(),
    'notes-property-name-id-to-name-text': overviewId ? dict([[str(overviewId), str('Page Overview')]]) : dict(),
    'link-style': str('DisplayMultipleTargetsOnly'),
    'link-page-widgets': str('True'),
    'link-new-window-page-widgets': str('False'),
    'generate-all-pages': str('True'),
    'page-ids-to-generate': list(),
    _IncludeWebFonts: bool(true),
    _WebFonts: list(),
    OptimizePng: bool(false),
    OptimizePngLevel: int(2),
    _WebFontMappings: list(),
    GenerateAllAdaptiveViews: bool(true),
    'annotations-sidebar': str('True'),
    'show-console': str('True'),
  }).map(([key, value]) => [str(key), value]);
}

function inspectHtmlPreviewConfig(buffer, { readRecords, parsePayload }) {
  if (!isRp9Buffer(buffer)) return { isRp9: false, record: null, graph: null, object: null, records: [] };
  const records = readRecords(buffer);
  const record = records.find(item => item.className === HTML_CONFIG_CLASS) ?? null;
  if (!record) return { isRp9: true, record: null, graph: null, object: null, records };
  const graph = parsePayload(record);
  const object = graph.objects.get(1) ?? [...graph.objects.values()].find(item => item.className === HTML_CONFIG_CLASS) ?? null;
  return { isRp9: true, record, graph, object, records };
}

export async function patchRp9HtmlPreviewConfig(buffer, engineDir) {
  if (!isRp9Buffer(buffer)) return { buffer, patched: false };
  const engine = await loadEngineModules(engineDir);
  const { record, graph, object, records } = inspectHtmlPreviewConfig(buffer, engine);
  if (!record || !graph || !object || object.body.entries.length > 0) {
    return { buffer, patched: false };
  }

  const strings = [...record.strings];
  const propertyIds = readAnnotationPropertyIds(records, engine.parsePayload, engine.field);
  object.body.entries = buildHtmlPreviewConfigEntries(strings, propertyIds);

  const raw = engine.encodeRecord(record, strings, engine.encodePayload(graph.roots));
  return { buffer: engine.replaceRecord(buffer, record, raw), patched: true };
}

export async function ensureRp9PreviewTemplate(scratchDir, engineDir) {
  if (process.env.AXURE_BLANK_TEMPLATE_RP9 || process.env.AXURE_BLANK_TEMPLATE) {
    return { active: false, reason: 'env' };
  }
  const engine = await loadEngineModules(engineDir);
  const resolved = engine.readBlankTemplate(9);
  if (resolved.source !== 'synthesized') {
    return { active: false, reason: resolved.source };
  }

  const templatePath = join(scratchDir, 'rp9-preview-blank.rp');
  try {
    const existing = await readFile(templatePath);
    const inspected = inspectHtmlPreviewConfig(existing, engine);
    if (inspected.isRp9 && inspected.object?.body?.entries?.length > 0) {
      process.env.AXURE_BLANK_TEMPLATE_RP9 = templatePath;
      return { active: true, path: templatePath, reused: true };
    }
  } catch {
    // Missing or unreadable cache file; regenerate cleanly below.
  }

  const blank = engine.synthesizeBlankProject({ version: 9 });
  const { buffer, patched } = await patchRp9HtmlPreviewConfig(blank, engineDir);
  if (!patched) return { active: false, reason: 'already-populated' };

  const tempPath = join(scratchDir, `rp9-preview-blank.${process.pid}.${Date.now()}.tmp`);
  try {
    await writeFile(tempPath, buffer);
    await rename(tempPath, templatePath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }

  process.env.AXURE_BLANK_TEMPLATE_RP9 = templatePath;
  return { active: true, path: templatePath, reused: false };
}

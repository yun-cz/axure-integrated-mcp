// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import { open, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const RP_MAGIC0 = 0xac;
const RP_MAGIC1 = 0xef;
const SUPPORTED_RP_VERSIONS = [9, 11];
const NULL_GUID = '0'.repeat(32);

const BINARY_OPS = {
  1: '&&', 2: '||', 3: '==', 4: '!=', 5: '>', 6: '<', 7: '>=', 8: '<=',
};
const OP_PRECEDENCE = { '||': 1, '&&': 2, '==': 3, '!=': 3, '>': 3, '<': 3, '>=': 3, '<=': 3 };

const PARSE_ERROR_RE = /Not an Axure|Unsupported manifest|Invalid LZ4|Manifest .* mismatch|Truncated|Unsupported Axure version|Unexpected end of JSON|incorrect header check|Not an Axure record|zlib|invalid stored block|unknown compression method/i;

const engineCache = new Map();
function loadEngine(engineDir) {
  if (!engineCache.has(engineDir)) {
    const from = (...parts) => import(pathToFileURL(join(engineDir, ...parts)));
    engineCache.set(engineDir, Promise.all([
      from('scripts', 'rp-records.mjs'),
      from('scripts', 'parse-payload.mjs'),
      from('scripts', 'ix-actions.mjs'),
    ]).then(([records, payload, ix]) => ({ ...records, ...payload, ...ix })));
  }
  return engineCache.get(engineDir);
}

function hexMagic(buffer, length = 2) {
  return [...buffer.subarray(0, Math.min(length, buffer.length))]
    .map(b => b.toString(16).padStart(2, '0')).join(' ');
}

function isZipSignature(buffer) {
  return buffer.length >= 4
    && buffer[0] === 0x50 && buffer[1] === 0x4b
    && ((buffer[2] === 0x03 && buffer[3] === 0x04)
      || (buffer[2] === 0x05 && buffer[3] === 0x06)
      || (buffer[2] === 0x07 && buffer[3] === 0x08));
}

function findZipVersionMarker(buffer) {
  const match = buffer.toString('latin1').match(/(\d+\.\d+\.\d+\.\d+)\.version/);
  return match ? match[1] : null;
}

export async function validateRpContainerFile(filePath, toolError) {
  if (typeof filePath !== 'string' || extname(filePath).toLowerCase() !== '.rp') return;
  let info;
  try { info = await stat(filePath); } catch { return; }
  if (!info.isFile()) return;

  const headSize = Math.min(info.size, 65536);
  const handle = await open(filePath, 'r');
  let head;
  let detectedZipVersion = null;
  try {
    head = Buffer.alloc(headSize);
    if (headSize > 0) await handle.read(head, 0, headSize, 0);
    if (isZipSignature(head)) {
      detectedZipVersion = findZipVersionMarker(head);
      if (!detectedZipVersion && info.size > headSize) {
        const tailSize = Math.min(info.size, 65536);
        const tail = Buffer.alloc(tailSize);
        await handle.read(tail, 0, tailSize, info.size - tailSize);
        detectedZipVersion = findZipVersionMarker(tail);
      }
    }
  } finally {
    await handle.close();
  }

  if (head.length < 8) {
    throw toolError(
      'E_FILE_CORRUPT',
      `无法解析 .rp 文件：文件长度不足（${head.length} 字节，至少需要 8 字节文件头）。请检查文件是否完整或重新导出。`,
      {
        stage: 'file-parse',
        file: filePath,
        nextAction: '检查源文件是否损坏或被截断，确认其为有效的 Axure RP 9 / RP 11 原型文件后重试。',
      }
    );
  }

  if (isZipSignature(head)) {
    const verLabel = detectedZipVersion ? `检测到版本 ${detectedZipVersion}，` : '';
    throw toolError(
      'E_UNSUPPORTED_RP_FORMAT',
      `不支持旧版 ZIP 封装的 .rp 文件（${verLabel}文件头 magic ${hexMagic(head)}）。当前仅支持新版原生容器格式（magic ac ef）的 Axure RP 9 与 RP 11 文件。请在 Axure RP 9 中打开该文件并通过「File -> Save As」另存为 RP 9 格式后再读取。`,
      {
        stage: 'file-format',
        file: filePath,
        detectedFormat: 'legacy-zip',
        ...(detectedZipVersion ? { detectedVersion: detectedZipVersion } : {}),
        magic: hexMagic(head),
        expectedMagic: 'ac ef',
        supportedVersions: SUPPORTED_RP_VERSIONS,
        nextAction: '在 Axure RP 9 中打开该旧版文件并另存为新的 RP 9 .rp 文件，再签出到工作区读取。',
      }
    );
  }

  if (head[0] !== RP_MAGIC0 || head[1] !== RP_MAGIC1) {
    throw toolError(
      'E_FILE_CORRUPT',
      `无法解析 .rp 文件：文件头（magic ${hexMagic(head)}）不是可识别的 Axure 原型容器（期望 ac ef）。该文件可能已损坏、并非真正的 .rp 原型，或使用了不受支持的封装格式。`,
      {
        stage: 'file-parse',
        file: filePath,
        magic: hexMagic(head),
        expectedMagic: 'ac ef',
        supportedVersions: SUPPORTED_RP_VERSIONS,
        nextAction: '核对文件内容是否为有效的 Axure RP 9 / RP 11 原型文件（而非纯文本或损坏副本）。',
      }
    );
  }

  const version = head.readUInt16LE(2);
  if (!SUPPORTED_RP_VERSIONS.includes(version)) {
    throw toolError(
      'E_UNSUPPORTED_RP_VERSION',
      `不支持的 Axure .rp 文件版本：RP ${version}。当前原生文件读取仅支持 Axure RP 9 与 Axure RP 11（桌面实时桥接仅支持 Windows Axure RP 9.0.0.3727）。`,
      {
        stage: 'file-format',
        file: filePath,
        detectedVersion: version,
        supportedVersions: SUPPORTED_RP_VERSIONS,
        nextAction: '请使用 Axure RP 9 或 Axure RP 11 格式的 .rp 文件。',
      }
    );
  }
}

export function normalizeEngineFileError(response) {
  if (!response?.isError) return response;
  const sc = response.structuredContent;
  if (!sc || sc.code !== 'E_TOOL_INPUT') return response;
  const raw = sc.originalMessage ?? sc.message ?? '';
  if (!PARSE_ERROR_RE.test(raw)) return response;

  const isUnsupportedVersion = /Unsupported Axure version/i.test(raw);
  const code = isUnsupportedVersion ? 'E_UNSUPPORTED_RP_VERSION' : 'E_FILE_CORRUPT';
  const stage = isUnsupportedVersion ? 'file-format' : 'file-parse';
  const message = isUnsupportedVersion
    ? `不支持的 Axure .rp 文件版本（${raw}）。当前原生读取仅支持 Axure RP 9 与 RP 11。`
    : `无法解析原型文件内容（${raw}）。文件可能已损坏、被截断或格式不受支持，请检查文件完整性。`;
  const nextAction = isUnsupportedVersion
    ? '请确认文件为 Axure RP 9 或 RP 11 原生容器格式（magic ac ef）。'
    : '检查文件是否为完整未损坏的 Axure .rp / .rplib 文件；若为旧版 RP 7/8 文件，请先在 Axure RP 9 中另存后再读取。';

  const diagnostics = Array.isArray(sc.diagnostics) && sc.diagnostics.length
    ? sc.diagnostics.map((d, i) => i === 0 ? { ...d, code, message, originalMessage: raw, pointer: '/file', nextAction } : d)
    : [{ code, message, originalMessage: raw, pointer: '/file', nextAction }];
  const updated = { ...sc, code, stage, message, originalMessage: raw, diagnostics };
  return {
    ...response,
    structuredContent: updated,
    content: [{ type: 'text', text: JSON.stringify(updated) }],
  };
}

// ---- Native Axure condition AST decoder ----

const isWidget = o => o.className.startsWith('Axure:DiagramObject:') || o.className === 'Axure:Repeater';
const strOf = n => (n && n.tag === 8 ? n.text : undefined);
const intOf = n => (n === undefined || n === null ? undefined : n.value);

function widgetDisplayName(widget, field) {
  const name = strOf(field(field(widget.body, 'name-block') ?? {}, 'text')) || strOf(field(widget.body, 'Name'));
  if (name) return name;
  const shortType = widget.className.replace(/^Axure:(?:DiagramObject:)?/, '');
  return `${shortType}#${widget.id}`;
}

function unwrapOuterParens(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    let quote = null;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) { balanced = false; break; }
      }
    }
    if (!balanced) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function decodeExprNode(graph, node, ctx, seen = new Set()) {
  const { field, guids, widgetsByGuid, panelStateByGuid } = ctx;
  const unsupported = (className, extra = {}) => ({
    status: 'unsupported',
    expression: null,
    predicate: { kind: 'unsupported', className, ...extra },
  });

  if (!node) return unsupported('null');
  if (node.tag === 3) {
    const obj = graph.objects.get(node.value);
    if (!obj) return unsupported('dangling-ref', { ref: guids[node.value - 1] ?? node.value });
    if (seen.has(obj.id)) return unsupported(obj.className, { reason: 'cycle' });
    seen.add(obj.id);
    try {
      return decodeExprObject(graph, obj, ctx, seen);
    } finally {
      seen.delete(obj.id);
    }
  }
  if (node.tag === 8) {
    return { status: 'parsed', expression: JSON.stringify(node.text), predicate: { kind: 'literal', valueType: 'string', value: node.text } };
  }
  if (node.tag === 0x19) {
    return { status: 'parsed', expression: String(Boolean(node.value)), predicate: { kind: 'literal', valueType: 'boolean', value: Boolean(node.value) } };
  }
  if (node.tag === 5 || node.tag === 6) {
    return { status: 'parsed', expression: String(node.value), predicate: { kind: 'literal', valueType: 'number', value: node.value } };
  }
  return unsupported(`tag:${node.tag}`);
}

function mergeStatus(statuses) {
  if (statuses.every(s => s === 'parsed')) return 'parsed';
  return 'partial';
}

function resolveWidgetTarget(graph, pathObj, ctx) {
  const { field, guids, widgetsByGuid } = ctx;
  const objId = field(pathObj?.body ?? {}, 'object-id')?.value;
  if (objId === undefined || objId === null) return { name: null, id: null, guid: null };
  const local = graph.objects.get(objId);
  const guid = guids[objId - 1] ?? null;
  if (local && isWidget(local)) {
    return { name: widgetDisplayName(local, field), id: local.id, guid: guid === NULL_GUID ? null : guid };
  }
  const byGuid = guid ? widgetsByGuid.get(guid) : null;
  if (byGuid) return { name: byGuid.name, id: byGuid.id, guid };
  return { name: `#${objId}`, id: objId, guid: guid === NULL_GUID ? null : guid };
}

function decodeExprObject(graph, obj, ctx, seen) {
  const { field, guids, panelStateByGuid } = ctx;
  const cls = obj.className;

  if (cls === 'Axure:Expr:GlobalVariableLiteral') {
    const name = strOf(field(obj.body, 'variable-name')) ?? '';
    return { status: 'parsed', expression: name || '<variable>', predicate: { kind: 'variable', name } };
  }

  if (cls === 'Axure:Expr:BooleanLiteral') {
    const raw = field(obj.body, 'value');
    const val = raw?.tag === 0x19 ? Boolean(raw.value) : String(strOf(raw) ?? '').toLowerCase() === 'true';
    return { status: 'parsed', expression: String(val), predicate: { kind: 'literal', valueType: 'boolean', value: val } };
  }

  if (cls === 'Axure:Expr:OptionLiteral') {
    const value = strOf(field(obj.body, 'Option')) ?? strOf(field(obj.body, 'value')) ?? '';
    return { status: 'parsed', expression: JSON.stringify(value), predicate: { kind: 'option', value } };
  }

  if (cls === 'Axure:Expr:DiagramObjectPathLiteral') {
    const pathObj = graph.objects.get(field(obj.body, 'value')?.value);
    const target = resolveWidgetTarget(graph, pathObj, ctx);
    const expr = target.name ? (target.name.startsWith('#') ? target.name : `@${target.name}`) : '<widget>';
    return { status: 'parsed', expression: expr, predicate: { kind: 'widget', ...target } };
  }

  if (cls === 'Axure:Expr:DynamicPanelDiagramLiteral') {
    const pathObj = graph.objects.get(field(obj.body, 'dynamic-panel-path')?.value);
    const panel = pathObj ? resolveWidgetTarget(graph, pathObj, ctx) : null;
    const stateSlot = field(obj.body, 'panel-diagram-id-objectid')?.value;
    const stateGuid = stateSlot ? guids[stateSlot - 1] : null;
    const stateName = (stateGuid && panelStateByGuid.get(stateGuid)) || stateGuid || '<state>';
    return {
      status: 'parsed',
      expression: `State(${JSON.stringify(stateName)})`,
      predicate: { kind: 'panelState', panel: panel?.name ?? null, state: stateName, guid: stateGuid },
    };
  }

  if (cls === 'Axure:Expr:KeyPressLiteral') {
    const character = intOf(field(obj.body, 'character'));
    const keys = intOf(field(obj.body, 'keys'));
    return {
      status: 'parsed',
      expression: `KeyPress(${character ?? ''}${keys !== undefined ? `, keys=${keys}` : ''})`,
      predicate: { kind: 'keyPress', character: character ?? null, keys: keys ?? null },
    };
  }

  if (cls === 'Axure:Expr:BoundaryDirectionLiteral') {
    const direction = strOf(field(obj.body, 'boundaryDirection')) ?? '';
    const value = strOf(field(obj.body, 'value')) ?? direction;
    return { status: 'parsed', expression: value, predicate: { kind: 'boundary', direction, value } };
  }

  if (cls === 'Axure:Expr:ArrayExpr') {
    const items = (field(obj.body, 'items')?.items ?? []).map(item => decodeExprNode(graph, item, ctx, seen));
    const status = mergeStatus(items.map(i => i.status));
    const expr = `[${items.map(i => i.expression ?? '<unsupported>').join(', ')}]`;
    return { status, expression: expr, predicate: { kind: 'array', items: items.map(i => i.predicate) } };
  }

  if (cls === 'Axure:Expr:StringLiteral') {
    const raw = strOf(field(obj.body, 'value')) ?? '';
    const scopeEntries = field(obj.body, 'scope')?.entries ?? [];
    if (!scopeEntries.length && !/\[\[.*\]\]/.test(raw)) {
      return { status: 'parsed', expression: JSON.stringify(raw), predicate: { kind: 'literal', valueType: 'string', value: raw } };
    }
    const bindings = {};
    const statuses = ['parsed'];
    let resolved = raw;
    for (const [kNode, vNode] of scopeEntries) {
      const alias = strOf(kNode);
      if (!alias) continue;
      const decoded = decodeExprNode(graph, vNode, ctx, seen);
      bindings[alias] = decoded.predicate;
      statuses.push(decoded.status);
      if (decoded.expression) {
        resolved = resolved.replace(new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), decoded.expression);
      }
    }
    const inner = resolved.startsWith('[[') && resolved.endsWith(']]')
      ? unwrapOuterParens(resolved.slice(2, -2))
      : resolved;
    return {
      status: mergeStatus(statuses),
      expression: resolved.startsWith('[[') && resolved.endsWith(']]') ? inner : JSON.stringify(resolved),
      isRuntimeTemplate: resolved.startsWith('[[') && resolved.endsWith(']]'),
      predicate: { kind: 'template', expression: inner, raw, bindings },
    };
  }

  if (cls === 'Axure:Expr:FCall') {
    const fn = strOf(field(obj.body, 'function-name')) ?? '';
    const args = (field(obj.body, 'args')?.items ?? []).map(arg => decodeExprNode(graph, arg, ctx, seen));
    if (fn === 'GetGlobalVariableValue' && args.length === 1 && args[0].predicate.kind === 'variable') {
      return args[0];
    }
    const status = fn ? mergeStatus(args.map(a => a.status)) : 'unsupported';
    const expression = fn ? `${fn}(${args.map(a => a.expression ?? '<unsupported>').join(', ')})` : null;
    return { status, expression, predicate: { kind: 'call', fn, args: args.map(a => a.predicate) } };
  }

  if (cls === 'Axure:Expr:BinaryExpr') {
    const opCode = intOf(field(obj.body, 'operation'));
    const op = BINARY_OPS[opCode];
    const left = decodeExprNode(graph, field(obj.body, 'left-expr'), ctx, seen);
    const right = decodeExprNode(graph, field(obj.body, 'right-expr'), ctx, seen);
    if (!op) {
      return {
        status: 'partial',
        expression: `${left.expression ?? '<unsupported>'} op(${opCode}) ${right.expression ?? '<unsupported>'}`,
        predicate: { kind: 'unsupported', className: cls, operation: opCode, left: left.predicate, right: right.predicate },
      };
    }

    // Unwrap RP/1 runtime condition wrapper: `[[expr]] == "true"` (or `true`).
    const isTrueLiteral = side => side.predicate.kind === 'literal'
      && ((side.predicate.valueType === 'boolean' && side.predicate.value === true)
        || (side.predicate.valueType === 'string' && side.predicate.value.toLowerCase() === 'true'));
    if (op === '==' && left.isRuntimeTemplate && isTrueLiteral(right)) {
      return {
        status: left.status,
        expression: left.predicate.expression,
        predicate: {
          kind: 'runtimeExpression',
          expression: left.predicate.expression,
          raw: left.predicate.raw,
          bindings: left.predicate.bindings,
        },
      };
    }
    if (op === '==' && right.isRuntimeTemplate && isTrueLiteral(left)) {
      return {
        status: right.status,
        expression: right.predicate.expression,
        predicate: {
          kind: 'runtimeExpression',
          expression: right.predicate.expression,
          raw: right.predicate.raw,
          bindings: right.predicate.bindings,
        },
      };
    }

    const parentPrec = OP_PRECEDENCE[op] ?? 3;
    const fmt = (side, isRight) => {
      const text = side.expression ?? '<unsupported>';
      if (side.predicate.kind !== 'binary') return text;
      const childPrec = OP_PRECEDENCE[side.predicate.op] ?? 3;
      const needParens = childPrec < parentPrec || (isRight && childPrec === parentPrec && op !== '&&' && op !== '||');
      return needParens ? `(${text})` : text;
    };
    const status = mergeStatus([left.status, right.status]);
    return {
      status,
      expression: `${fmt(left, false)} ${op} ${fmt(right, true)}`,
      predicate: { kind: 'binary', op, left: left.predicate, right: right.predicate },
    };
  }

  return { status: 'unsupported', expression: null, predicate: { kind: 'unsupported', className: cls } };
}

function decodeCaseCondition(graph, kase, ctx) {
  const { field, guids } = ctx;
  const ref = field(kase.body, 'Condition');
  const nullId = guids.indexOf(NULL_GUID) + 1;
  if (!ref || (nullId && ref.value === nullId)) {
    return { conditionStatus: 'none', conditionExpression: null, conditionPredicate: null };
  }
  const decoded = decodeExprNode(graph, ref, ctx);
  return {
    conditionStatus: decoded.status,
    conditionExpression: decoded.expression,
    conditionPredicate: decoded.predicate,
  };
}

function readConditionMap(records, engine) {
  const { parsePayload, field, EVENTS } = engine;
  const eventNames = new Map(Object.entries(EVENTS).map(([name, type]) => [type, name]));
  const graphs = new Map();
  for (const record of records) {
    if (!record.strings) continue;
    try { graphs.set(record.index, parsePayload(record)); } catch { /* ignore unparseable */ }
  }

  const widgetsByGuid = new Map();
  const panelStateByGuid = new Map();
  const pageRecordByGuid = new Map();
  for (const record of records) {
    const graph = graphs.get(record.index);
    if (!graph) continue;
    const guids = graph.roots.find(n => n.tag === 0x1e)?.values ?? [];
    if (record.className === 'Axure:Page') {
      const pkgIdx = graph.roots.find(n => n.tag === 0x12)?.value;
      const pkgGuid = pkgIdx ? guids[pkgIdx - 1] : null;
      if (pkgGuid) pageRecordByGuid.set(pkgGuid, record.index);
    }
    if (record.className === 'Axure:PanelState') {
      for (const obj of graph.objects.values()) {
        if (obj.className !== 'Axure:PanelDiagram') continue;
        const g = guids[obj.id - 1];
        const name = strOf(field(obj.body, 'Name'));
        if (g && name) panelStateByGuid.set(g, name);
      }
    }
    for (const obj of graph.objects.values()) {
      if (!isWidget(obj)) continue;
      const g = guids[obj.id - 1];
      if (g && g !== NULL_GUID) widgetsByGuid.set(g, { name: widgetDisplayName(obj, field), id: obj.id, record: record.index });
    }
  }

  const pageRecordByName = new Map();
  const docRecord = records.find(r => r.className === 'Axure:DesignDocument');
  if (docRecord && graphs.has(docRecord.index)) {
    const dg = graphs.get(docRecord.index);
    const docGuids = dg.roots.find(n => n.tag === 0x1e)?.values ?? [];
    for (const obj of dg.objects.values()) {
      if (obj.className !== 'Axure:PackageInfo') continue;
      const pkgId = field(obj.body, 'package-id');
      if (docRecord.strings[pkgId?.values?.[0] - 1] !== 'Axure:Page') continue;
      const name = strOf(field(obj.body, 'package-name'));
      const guid = docGuids[pkgId.values[1] - 1];
      if (name && guid && pageRecordByGuid.has(guid)) pageRecordByName.set(name, pageRecordByGuid.get(guid));
    }
  }

  const extractOwnerEvents = (graph, mapNode, ctx) => {
    const out = [];
    if (!mapNode) return out;
    const nodeTable = field(mapNode.body, 'node-table');
    const target = id => {
      const entry = nodeTable?.entries?.find(([key]) => key.value === id);
      return entry ? graph.objects.get(entry[1].value) : undefined;
    };
    const tree = graph.objects.get(field(mapNode.body, 'tree')?.value);
    const childrenOf = obj => (field(obj?.body ?? {}, 'children')?.items ?? [])
      .map(item => graph.objects.get(item.value)).filter(Boolean);
    for (const eventNode of childrenOf(tree)) {
      const event = target(eventNode.id);
      if (!event || event.className !== 'Axure:InteractionEvent') continue;
      const eventType = intOf(field(event.body, 'event-type'));
      const cases = [];
      for (const caseNode of childrenOf(eventNode)) {
        const kase = target(caseNode.id);
        if (!kase) continue;
        cases.push(decodeCaseCondition(graph, kase, ctx));
      }
      out.push({ event: eventNames.get(eventType) ?? `Event(${eventType})`, cases });
    }
    return out;
  };

  const ownerEvents = new Map();
  for (const record of records) {
    if (!['Axure:Page', 'Axure:PanelState', 'Axure:Master'].includes(record.className)) continue;
    const graph = graphs.get(record.index);
    if (!graph) continue;
    const guids = graph.roots.find(n => n.tag === 0x1e)?.values ?? [];
    const ctx = { field, guids, widgetsByGuid, panelStateByGuid };
    for (const obj of graph.objects.values()) {
      if (obj.className === 'Axure:Page' || obj.className === 'Axure:Master') {
        const mapNode = graph.objects.get(field(obj.body, 'interactionmap')?.value);
        const events = extractOwnerEvents(graph, mapNode, ctx);
        if (events.length) ownerEvents.set(`${record.index}:page`, events);
      } else if (isWidget(obj)) {
        const mapNode = graph.objects.get(field(obj.body, 'InteractionMap')?.value);
        const events = extractOwnerEvents(graph, mapNode, ctx);
        if (events.length) ownerEvents.set(`${record.index}:${obj.id}`, events);
      }
    }
  }
  return { ownerEvents, pageRecordByName };
}

function applyDecodedToInteractions(interactions, decodedEvents) {
  if (!Array.isArray(interactions) || !Array.isArray(decodedEvents)) return;
  interactions.forEach((ix, eventIndex) => {
    const matched = decodedEvents[eventIndex]?.event === ix.event
      ? decodedEvents[eventIndex]
      : decodedEvents.find(e => e.event === ix.event);
    if (!matched) return;
    (ix.cases ?? []).forEach((kase, caseIndex) => {
      const decoded = matched.cases[caseIndex];
      if (!decoded) return;
      Object.assign(kase, decoded);
    });
  });
}

function formatInteractionLines(label, interactions) {
  const lines = [];
  for (const ix of interactions ?? []) {
    const head = `${label} ${ix.event}${ix.disabled ? '（已禁用）' : ''}`;
    if (!ix.cases?.length) { lines.push(`${head} →（无用例）`); continue; }
    ix.cases.forEach((c, i) => {
      const cond = c.conditionExpression
        ? ` [if ${c.conditionExpression}]`
        : c.conditionStatus === 'unsupported' ? ' [if <unsupported>]' : '';
      lines.push(`${head} → Case ${i + 1}${c.description ? `「${c.description}」` : ''}${cond}${c.disabled ? '（已禁用）' : ''}`);
      for (const a of c.actions ?? []) lines.push(`    · ${a.human}${a.disabled ? '（已禁用）' : ''} [${a.type}]`);
    });
  }
  return lines;
}

export async function enrichRpInspectConditions(response, engineDir, fallbackFilePath) {
  if (!response || response.isError || !engineDir) return response;
  const sc = response.structuredContent;
  if (!sc || !['interactions', 'widget', 'interaction-lint'].includes(sc.view)) return response;
  const filePath = typeof sc.file === 'string' ? sc.file : fallbackFilePath;
  if (typeof filePath !== 'string') return response;

  let bytes;
  try { bytes = await readFile(filePath); } catch { return response; }
  if (bytes.length < 8 || bytes[0] !== RP_MAGIC0 || bytes[1] !== RP_MAGIC1) return response;

  const engine = await loadEngine(engineDir);
  const { ownerEvents, pageRecordByName } = readConditionMap(engine.readRecords(bytes), engine);

  if (sc.view === 'interactions') {
    for (const item of sc.items ?? []) {
      const key = item.kind === 'page' ? `${item.record}:page` : `${item.record}:${item.id}`;
      applyDecodedToInteractions(item.interactions, ownerEvents.get(key));
    }
    for (const item of sc.contained ?? []) {
      applyDecodedToInteractions(item.interactions, ownerEvents.get(`${item.record}:${item.id}`));
    }
    for (const page of sc.pages ?? []) {
      const rec = pageRecordByName.get(page.name);
      if (rec === undefined) continue;
      applyDecodedToInteractions(page.pageInteractions, ownerEvents.get(`${rec}:page`));
      for (const w of page.widgets ?? []) {
        applyDecodedToInteractions(w.interactions, ownerEvents.get(`${rec}:${w.id}`));
      }
    }
    if (Array.isArray(sc.human) && sc.human.length) {
      sc.human = (sc.items ?? []).flatMap(item => formatInteractionLines(
        item.kind === 'page' ? `[页面] ${item.page}` : `${item.page}/${item.name || `#${item.id}`}`,
        item.interactions
      ));
    }
  } else if (sc.view === 'widget') {
    const key = `${sc.record}:${sc.id}`;
    applyDecodedToInteractions(sc.interactions?.tree, ownerEvents.get(key));
    if (Array.isArray(sc.interactions?.tree) && Array.isArray(sc.interactions?.human)) {
      sc.interactions.human = formatInteractionLines(sc.name || `#${sc.id}`, sc.interactions.tree);
    }
  } else if (sc.view === 'interaction-lint') {
    const eventCursor = new Map();
    for (const ev of sc.events ?? []) {
      const key = ev.target?.record !== undefined && ev.target?.id !== undefined
        ? `${ev.target.record}:${ev.target.id}`
        : pageRecordByName.has(ev.page) ? `${pageRecordByName.get(ev.page)}:page` : null;
      if (!key) continue;
      const list = ownerEvents.get(key) ?? [];
      const cursorKey = `${key}:${ev.event}`;
      const seenCount = eventCursor.get(cursorKey) ?? 0;
      const matching = list.filter(item => item.event === ev.event);
      const decoded = matching[seenCount] ?? matching[0];
      eventCursor.set(cursorKey, seenCount + 1);
      if (!decoded) continue;
      for (const group of ev.groups ?? []) {
        for (const entry of group.cases ?? []) {
          const info = decoded.cases[entry.caseIndex - 1];
          if (info) Object.assign(entry, info);
        }
      }
    }
  }

  return {
    ...response,
    structuredContent: sc,
    content: [{ type: 'text', text: JSON.stringify(sc) }],
  };
}

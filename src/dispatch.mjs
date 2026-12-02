// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { enrichRpInspectConditions, normalizeEngineFileError, validateRpContainerFile } from './rp-inspect-ext.mjs';

export const fileTools = [
  'generate_prototype', 'revise_prototype', 'generate_from_image', 'sync_prototype',
  'prototype_recipe', 'diagnose_prototype', 'runtime_info', 'export_prototype',
  'verify_prototype', 'rp_inspect', 'rp_patch', 'axure_open', 'axure_save',
];
export const studioTools = [
  'studio_open_project', 'studio_describe', 'studio_inspect', 'studio_command',
  'studio_scenario', 'studio_screenshot', 'studio_export', 'studio_merge',
  'studio_history', 'studio_stage', 'studio_design', 'studio_media', 'studio_operations',
];
export const liveOperations = ['launch', 'status', 'document', 'set_text', 'move', 'undo', 'redo', 'save', 'open'];

const fileInputs = {
  generate_prototype: ['source', 'sourcePath', 'baseRp', 'template'],
  revise_prototype: ['source', 'rp'],
  generate_from_image: ['image', 'baseRp'],
  sync_prototype: ['source', 'sourcePath', 'rp', 'path', 'rpFile', 'file', 'baseRp', 'baseline', 'baselinePath', 'from'],
  prototype_recipe: [],
  diagnose_prototype: ['source', 'baseline'],
  runtime_info: [],
  export_prototype: [],
  verify_prototype: ['html'],
  rp_inspect: [],
  rp_patch: ['path', 'rp', 'file', 'rpFile', 'source'],
  axure_open: ['path', 'rp', 'file', 'rpFile'],
  axure_save: [],
};
const fileOutputs = {
  generate_prototype: ['output'],
  revise_prototype: ['output', 'outSource'],
  generate_from_image: ['output', 'outSource'],
  sync_prototype: ['output', 'outRp', 'outSource', 'outSpec', 'to'],
  export_prototype: ['output'],
  verify_prototype: ['screenshot', 'storyboard'],
  axure_save: ['as'],
};
const studioInputs = ['sourcePath', 'rpPath', 'baseRpPath', 'baselinePath', 'bundleDir', 'externalSourcePath'];
const studioOutputs = ['outPath', 'outRpPath', 'outRp1Path', 'output', 'outReportPath', 'outDir', 'targetProjectDir', 'screenshotDir', 'exportDir'];

export function toolError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

export function result(value, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError };
}

function includes(root, path) {
  const rest = relative(root, path);
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

async function workspacePath(root, path, { cwd = root, existing = false, fresh = false } = {}) {
  if (typeof path !== 'string' || !path.trim()) throw toolError('E_WORKSPACE_PATH', 'Specify a path inside the managed workspace.');
  const absolute = resolve(cwd, path);
  if (!includes(root, absolute)) throw toolError('E_WORKSPACE_PATH', 'The path is outside the managed workspace.');
  if (process.platform === 'win32') {
    const parts = relative(root, absolute).split(sep);
    if (parts.some(part => /:|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw toolError('E_WORKSPACE_PATH', 'The path contains an unsupported Windows file name.');
    }
  }
  let parent = absolute;
  while (true) {
    try {
      const canonical = await realpath(parent);
      if (!includes(root, canonical)) throw toolError('E_WORKSPACE_PATH', 'The path resolves outside the managed workspace.');
      if (fresh && parent === absolute) throw toolError('E_OUTPUT_EXISTS', 'Choose a new output path.');
      return absolute;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (existing) throw toolError('E_WORKSPACE_PATH', 'The workspace input does not exist.');
      const entry = await lstat(parent).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (entry?.isSymbolicLink()) throw toolError('E_WORKSPACE_PATH', 'The path contains a link with an unavailable target.');
      if (parent === root) throw error;
      parent = dirname(parent);
    }
  }
}

function requireFields(args, fields) {
  for (const key of fields) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      throw toolError('E_ARGUMENT', `${key} is required.`);
    }
  }
}

async function normalizePaths(root, args, keys, options) {
  for (const key of keys) if (args[key] !== undefined) args[key] = await workspacePath(root, args[key], options);
}

async function checkout(root, { source }) {
  requireFields({ source }, ['source']);
  const input = await realpath(resolve(root, source));
  if (!['.rp', '.rplib'].includes(extname(input).toLowerCase()) || !(await stat(input)).isFile()) {
    throw toolError('E_ARGUMENT', 'Checkout accepts a .rp or .rplib file.');
  }
  const directory = await mkdtemp(join(root, 'checkout-'));
  const path = join(directory, basename(input));
  await copyFile(input, path, constants.COPYFILE_EXCL);
  return result({ targetMode: 'file', status: 'checked-out', source: input, path });
}

async function nativeFileArgs(root, name, args) {
  if (name === 'prototype_recipe' || name === 'runtime_info') return args;
  const cwd = await workspacePath(root, args.cwd ?? args.projectDir ?? root, { existing: true });
  args.cwd = cwd;
  delete args.projectDir;
  if (args.overwrite === true) throw toolError('E_OUTPUT_EXISTS', 'Choose a new output path instead of overwriting.');
  if (name === 'generate_prototype' || name === 'revise_prototype') {
    if (args.async) throw toolError('E_ARGUMENT', 'Run this operation synchronously.');
    if (args.verifyEngine && args.verifyEngine !== 'studio-html') throw toolError('E_ENGINE', 'Use the studio-html verification engine.');
    if (name === 'generate_prototype') args.verifyEngine = 'studio-html';
  }
  if (typeof args.spec === 'string' && !/^\s*[\[{]/.test(args.spec)) {
    args.spec = await workspacePath(root, args.spec, { cwd, existing: true });
  }
  if (name === 'rp_patch') {
    requireFields(args, ['output']);
    if (!fileInputs.rp_patch.some(key => args[key])) throw toolError('E_ARGUMENT', 'Pass a path to a working copy.');
    args.output = await workspacePath(root, args.output, { cwd, fresh: true });
    args.overwrite = false;
  }
  if (name === 'rp_inspect' && !['path', 'rp', 'file', 'rpFile', 'source'].some(key => args[key])) {
    throw toolError('E_ARGUMENT', 'Pass the .rp file to inspect.');
  }
  if (name === 'verify_prototype') {
    if (args.engine && args.engine !== 'studio-html') throw toolError('E_ENGINE', 'Use the studio-html verification engine.');
    args.engine = 'studio-html';
  }
  if (name === 'revise_prototype' && !args.dryRun) requireFields(args, ['output']);
  await normalizePaths(root, args, fileInputs[name], { cwd, existing: true });
  for (const key of fileOutputs[name] ?? []) {
    if (args[key] !== undefined && !(key === 'output' && args[key] === 'auto' && name === 'generate_prototype')) {
      await normalizePaths(root, args, [key], { cwd, fresh: true });
    }
  }
  return args;
}

async function nativeStudioArgs(root, name, args) {
  if (args.url !== undefined || (args.port !== undefined && !(name === 'studio_open_project' && args.port === 0))) {
    throw toolError('E_STUDIO_SCOPE', 'Connect by managed projectDir.');
  }
  if (args.axurePreviewUrl !== undefined) throw toolError('E_ENGINE', 'Run against the local Studio preview.');
  if (name === 'studio_describe') return args;
  if (name === 'studio_open_project' && ['list', 'close_all'].includes(args.action)) return args;
  requireFields(args, ['projectDir']);
  args.projectDir = await workspacePath(root, args.projectDir);
  if (args.cwd !== undefined) args.cwd = await workspacePath(root, args.cwd, { existing: true });
  await normalizePaths(root, args, studioInputs, { existing: true });
  await normalizePaths(root, args, studioOutputs, { fresh: name === 'studio_export' || args.rebuildRp === true });
  if (name === 'studio_export') {
    if (args.overwrite) throw toolError('E_OUTPUT_EXISTS', 'Choose a new output path instead of overwriting.');
    if (args.verifyEngine && args.verifyEngine !== 'studio-html') throw toolError('E_ENGINE', 'Use the studio-html verification engine.');
    args.verifyEngine = 'studio-html';
  }
  if (name === 'studio_merge') {
    args.prefer ??= 'fail';
    if (args.mode === 'apply' && (!Number.isInteger(args.baseRevision) || !args.previewHash || !args.idempotencyKey)) {
      throw toolError('E_PREVIEW_REQUIRED', 'Preview the merge first and provide baseRevision, previewHash and idempotencyKey.');
    }
  }
  return args;
}

async function nativeLive(root, live, args) {
  const { pid, ...request } = args;
  if (!Number.isInteger(pid) || pid < 1 || !liveOperations.includes(request.op)) {
    throw toolError('E_ARGUMENT', 'Specify the bridge process PID and a supported live operation.');
  }
  const status = await live(pid, { op: 'status' });
  if (request.op === 'status') return status;
  if (status.build !== '9.0.0.3727' || status.pid !== pid || !status.capabilities?.includes(request.op)) {
    throw toolError('E_LIVE_UNSUPPORTED', `${request.op} is unavailable for this RP9 bridge. Reported build: ${status.build ?? 'unknown'}.`);
  }
  if (['set_text', 'move', 'undo', 'redo', 'save'].includes(request.op)) requireFields(request, ['documentId']);
  if (['set_text', 'move'].includes(request.op)) requireFields(request, ['pageId', 'widgetId']);
  if (request.op === 'set_text' && typeof request.text !== 'string') throw toolError('E_ARGUMENT', 'text must be a string.');
  if (request.op === 'move' && ![request.x, request.y].every(Number.isFinite)) throw toolError('E_ARGUMENT', 'x and y must be finite numbers.');
  if (request.op === 'open') {
    request.path = await workspacePath(root, request.path, { existing: true });
    if (extname(request.path).toLowerCase() !== '.rp') throw toolError('E_ARGUMENT', 'Live open requires a .rp work file.');
  }
  if (request.op === 'save') {
    const current = await live(pid, { op: 'document' });
    if (current.documentId !== request.documentId) throw toolError('E_LIVE_DOCUMENT_CHANGED', 'Read the active document again before saving.');
    await workspacePath(root, current.path, { existing: true });
  }
  return live(pid, request);
}

function rpInputPathsFor(name, args) {
  const keys = {
    generate_prototype: ['baseRp', 'template'],
    rp_inspect: ['path', 'rp', 'file', 'rpFile', 'source'],
    rp_patch: ['path', 'rp', 'file', 'rpFile', 'source'],
    revise_prototype: ['rp'],
    export_prototype: ['rp', 'source'],
    verify_prototype: ['rp'],
    generate_from_image: ['baseRp'],
    sync_prototype: ['rp', 'path', 'rpFile', 'file', 'baseRp'],
    axure_open: ['path', 'rp', 'file', 'rpFile'],
    studio_merge: ['rpPath', 'baseRpPath'],
  }[name] ?? [];
  const base = args.cwd;
  const out = [];
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) out.push(base ? resolve(base, val) : val);
  }
  return out;
}

export function createDispatcher({ root, engine, live, launchLive, engineDir }) {
  const canonicalRoot = mkdir(root, { recursive: true }).then(() => realpath(root));
  return async (name, { target, widgetTarget, ...args } = {}) => {
    const directory = await canonicalRoot;
    const expected = fileTools.includes(name) || ['axure_file_checkout', 'axure_library'].includes(name) ? 'file'
      : studioTools.includes(name) ? 'studio' : name === 'axure_live' ? 'live' : undefined;
    if (!expected || target !== expected) throw toolError('E_TARGET', `Specify target=${expected ?? 'file, studio or live'} for ${name}.`);
    if (name === 'axure_file_checkout') return checkout(directory, args);
    if (name === 'axure_live' && args.op === 'launch') {
      if (Object.keys(args).length !== 1) throw toolError('E_ARGUMENT', 'Launch uses the configured installation and does not accept a PID or document arguments.');
      return result({ targetMode: target, ...(await launchLive(directory)) });
    }
    if (name === 'axure_live') return result({ targetMode: target, ...(await nativeLive(directory, live, args)) });
    if (['rp_patch', 'rp_inspect'].includes(name) && widgetTarget !== undefined) args.target = widgetTarget;
    if (name === 'axure_library') {
      requireFields(args, ['source']);
      if (extname(args.source).toLowerCase() !== '.rplib') throw toolError('E_ARGUMENT', 'Use a .rplib source.');
      const source = resolve(directory, args.source);
      if (args.op === 'index') {
        const flags = ['--json'];
        if (args.folder) flags.push('--folder', args.folder);
        if (args.limit) flags.push('--limit', String(args.limit));
        return normalizeEngineFileError(await engine('rp_command', { action: 'run', command: 'index-library', args: [source, ...flags], cwd: directory }));
      }
      requireFields(args, ['path', 'output', 'sourcePage', 'targetPage', 'name']);
      const path = await workspacePath(directory, args.path, { existing: true });
      if (engineDir) await validateRpContainerFile(path, toolError);
      const output = await workspacePath(directory, args.output, { fresh: true });
      const flags = args.widget ? ['--source-widget', args.widget] : [];
      return normalizeEngineFileError(await engine('rp_command', { action: 'run', command: 'clone-library-widget', args: [source, path, output, args.sourcePage, args.targetPage, args.name, ...flags], session: false, cwd: directory }));
    }
    const adapted = await (target === 'file' ? nativeFileArgs(directory, name, args) : nativeStudioArgs(directory, name, args));
    const rpInputs = rpInputPathsFor(name, adapted);
    if (engineDir) {
      for (const candidate of rpInputs) await validateRpContainerFile(candidate, toolError);
    }
    let response = normalizeEngineFileError(await engine(name, adapted));
    if (name === 'rp_inspect' && engineDir && !response?.isError) {
      response = await enrichRpInspectConditions(response, engineDir, rpInputs[0]);
    }
    return { ...response, structuredContent: { ...response.structuredContent, targetMode: target } };
  };
}

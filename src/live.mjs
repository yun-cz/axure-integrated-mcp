// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { toolError } from './dispatch.mjs';

const execFileAsync = promisify(execFile);

export async function launchLive(workRoot, environment) {
  if (process.platform !== 'win32') throw toolError('E_LIVE_UNAVAILABLE', 'RP9 live editing requires Windows.');
  const axureExe = environment.AXURE_APP_RP9;
  if (!axureExe || !isAbsolute(axureExe)) {
    throw toolError('E_LIVE_INSTALL', 'Set AXURE_APP_RP9 to the absolute path of your installed AxureRP9.exe.');
  }
  const launcher = fileURLToPath(new URL('../live/Start-Rp9.ps1', import.meta.url));
  let stdout;
  try {
    ({ stdout } = await execFileAsync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-File', launcher, '-AxureExe', axureExe, '-WorkRoot', workRoot,
    ], { env: environment, windowsHide: true, timeout: 30_000 }));
  } catch (error) {
    throw toolError('E_LIVE_LAUNCH', error.stderr?.trim() || 'Axure RP9 bridge launch failed. Check the editor before retrying.');
  }
  let result;
  try { result = JSON.parse(stdout); }
  catch { throw toolError('E_LIVE_PROTOCOL', 'The RP9 launcher did not report a valid process. Check the editor before retrying.'); }
  if (!Number.isInteger(result?.pid) || result.pid < 1 || result.build !== '9.0.0.3727') {
    throw toolError('E_LIVE_PROTOCOL', 'The RP9 launcher did not report the supported build and PID.');
  }
  return result;
}

export function callLive(pid, request) {
  if (process.platform !== 'win32') throw toolError('E_LIVE_UNAVAILABLE', 'RP9 live editing requires a Windows bridge.');
  return new Promise((resolve, reject) => {
    const pipe = createConnection(`\\\\.\\pipe\\AxureRp9Mcp-${pid}`);
    let pending = '';
    function fail(code, message) {
      pipe.destroy();
      reject(toolError(code, message));
    }
    pipe.setEncoding('utf8');
    pipe.setTimeout(12_000, () => fail('E_LIVE_TIMEOUT', 'The RP9 bridge did not return a reply. Check the current window before retrying.'));
    pipe.once('connect', () => pipe.write(`${JSON.stringify(request)}\n`));
    pipe.once('error', error => fail('E_LIVE_UNAVAILABLE', `No RP9 bridge response for PID ${pid} (${error.code ?? 'connection error'}).`));
    pipe.once('end', () => fail('E_LIVE_PROTOCOL', 'The RP9 bridge closed before sending a complete reply.'));
    pipe.on('data', chunk => {
      pending += chunk;
      if (pending.length > 4 * 1024 * 1024) return fail('E_LIVE_PROTOCOL', 'The RP9 bridge sent a reply that exceeds the size limit.');
      const end = pending.indexOf('\n');
      if (end < 0) return;
      try {
        const response = JSON.parse(pending.slice(0, end).replace(/^\uFEFF/, ''));
        if (response.ok === false && typeof response.error?.message === 'string') {
          return fail(response.error.code ?? 'E_LIVE', response.error.message);
        }
        if (response.ok !== true || !response.result || typeof response.result !== 'object' || Array.isArray(response.result)) {
          return fail('E_LIVE_PROTOCOL', 'The RP9 bridge returned an invalid reply.');
        }
        pipe.destroy();
        resolve(response.result);
      } catch {
        fail('E_LIVE_PROTOCOL', 'The RP9 bridge returned invalid JSON.');
      }
    });
  });
}

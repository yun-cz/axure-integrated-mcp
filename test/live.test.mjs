// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { callLive } from '../src/live.mjs';

test('exchanges a newline-delimited request and a structured reply with the named pipe', { skip: process.platform !== 'win32' }, async () => {
  const pid = process.pid;
  const expected = { op: 'set_text', documentId: 'document', pageId: 'page', widgetId: 'button', text: '开始闯关' };
  let input;
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', chunk => {
      request += chunk;
      const ending = request.indexOf('\n');
      if (ending < 0) return;
      input = JSON.parse(request.slice(0, ending));
      socket.end(JSON.stringify({ ok: true, result: { documentId: 'document', text: input.text } }) + '\n');
    });
  });
  server.listen(`\\\\.\\pipe\\AxureRp9Mcp-${pid}`);
  await once(server, 'listening');
  try {
    const output = await callLive(pid, expected);
    assert.deepEqual(input, expected);
    assert.deepEqual(output, { documentId: 'document', text: '开始闯关' });
  } finally {
    server.close();
    await once(server, 'close');
  }
});

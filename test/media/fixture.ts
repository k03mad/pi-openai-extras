import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {TestContext} from 'node:test';

import type {Client, Task} from '../../app/lib/types.ts';

export const bytes = Buffer.from([0, 1, 255]);

export const fixture = async (t: TestContext, file: string): Promise<Task> => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'pi-media-'));
  t.after(() => rm(cwd, {force: true, recursive: true}));
  await writeFile(path.join(cwd, file), bytes);

  const client: Client = {
    post: () => assert.fail('Unexpected POST'),
    call: () => assert.fail('Unexpected MCP call'),
  };

  return {
    ctx: {cwd} as Task['ctx'],
    client,
    signal: new AbortController().signal,
    progress: t.mock.fn(),
  };
};

export const stream = (...events: unknown[]): Response =>
  new Response(
    `: keepalive\r\n\r\n${events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('')}data: [DONE]\r\n\r\n`,
  );

export const completed = {type: 'response.completed'};

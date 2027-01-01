import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import type {TestContext} from 'node:test';

import {SessionManager} from '@earendil-works/pi-coding-agent';

import type {Task} from '../../app/lib/types.ts';

export const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAwAAAAIEAAAAAC4H51uAAAAKElEQVQI12P8/58BK2C8nYtDYttt7BIsd/JwSOA0ylMFh4TKJAbSAAC5CQiaWo+17QAAAABJRU5ErkJggg==';

export const gif = Buffer.from(
  'R0lGODlhBAAEAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAABAAEAAACBISPCQUAIfkEAAAAAAAsAAAAAAQABACAAIAAAAAAAgSEjwkFADs=',
  'base64',
);

export const fixture = async (t: TestContext): Promise<Task> => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'pi-image-'));
  t.after(() => rm(cwd, {force: true, recursive: true}));

  const sessionManager: Task['ctx']['sessionManager'] = SessionManager.inMemory(cwd);

  return {
    ctx: {cwd, sessionManager} as Task['ctx'],
    signal: new AbortController().signal,
    progress: t.mock.fn(),
    client: {
      post: () => Promise.resolve(Response.json({data: [{b64_json: png}]})),
      call: () => assert.fail('Unexpected MCP call'),
    },
  };
};

export const encoder = (t: TestContext, failure?: Error): string[][] => {
  const calls: string[][] = [];

  t.mock.method(
    childProcess,
    'execFile',
    (
      name: string,
      args: string[],
      options: {signal: AbortSignal},
      finish: (err: Error | undefined, bytes: Buffer) => void,
    ) => {
      assert.equal(name, 'magick');
      options.signal.throwIfAborted();
      calls.push(args);
      const stdin = new PassThrough();
      stdin.on('data', data => assert.deepEqual(data, Buffer.from(png, 'base64')));
      stdin.on('end', () => finish(failure, gif));
      return {stdin};
    },
  );

  return calls;
};

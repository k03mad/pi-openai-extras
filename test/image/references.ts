import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import type {ImageContent} from '@earendil-works/pi-ai';
import {SessionManager} from '@earendil-works/pi-coding-agent';

import {references} from '../../app/image/references.ts';

import {fixture, png} from './fixture.ts';

const image = (data: string): ImageContent => ({type: 'image', data, mimeType: 'image/png'});

test('selects only the requested recent user and tool images on this branch, in original order', async t => {
  const task = await fixture(t);
  const session = SessionManager.inMemory(task.ctx.cwd);

  const root = session.appendMessage({
    role: 'user',
    content: [image('old'), image(png)],
    timestamp: 1,
  });

  session.appendMessage({role: 'user', content: [image('other branch')], timestamp: 2});
  session.branch(root);
  const webp = Buffer.from('RIFF0000WEBP').toString('base64');

  session.appendMessage({
    role: 'toolResult',
    toolCallId: 'id',
    toolName: 'read',
    isError: false,
    timestamp: 3,
    content: [image(webp), {type: 'text', text: 'preview'}, image('/9j/')],
  });

  session.appendMessage({role: 'user', content: 'Combine the last three', timestamp: 4});
  session.appendCustomEntry('status');
  task.ctx.sessionManager = session;

  const results = await references(task, undefined, 3);

  assert.deepEqual(results, [
    {image_url: `data:image/png;base64,${png}`},
    {image_url: `data:image/webp;base64,${webp}`},
    {image_url: 'data:image/jpeg;base64,/9j/'},
  ]);
});

test('does not silently generate without the requested references', async t => {
  const task = await fixture(t);

  await assert.rejects(references(task, undefined, 1), /found 0/u);
});

test('rejects oversized session images', async t => {
  const task = await fixture(t);
  const session = SessionManager.inMemory(task.ctx.cwd);
  session.appendMessage({role: 'user', content: [image('A'.repeat(28_000_000))], timestamp: 1});
  task.ctx.sessionManager = session;

  await assert.rejects(references(task, undefined, 1), /size limit/u);
});

test('rejects mixing session and explicit references', async t => {
  const task = await fixture(t);

  await assert.rejects(references(task, ['file.png'], 1), /either images or recent/u);
});

test('does not pass arbitrary file contents to the image endpoint', async t => {
  const task = await fixture(t);
  await writeFile(path.join(task.ctx.cwd, 'not.png'), 'text');

  await assert.rejects(references(task, ['not.png']), /PNG, JPEG or WebP/u);
});

test('checks public addresses even for references with image extensions', async t => {
  const task = await fixture(t);
  t.mock.method(dns, 'lookup', () => Promise.resolve([]));

  await assert.rejects(references(task, ['https://example.org/a.png']), /public addresses/u);
});

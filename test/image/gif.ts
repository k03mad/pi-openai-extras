import assert from 'node:assert/strict';
import {test} from 'node:test';

import {animation} from '../../app/image/gif.ts';
import {execute} from '../../app/image/tool.ts';

import {encoder, fixture, gif, png} from './fixture.ts';

test('cuts a row-major sheet, drops unused cells and sets the delay in centiseconds', async t => {
  const calls = encoder(t);
  const sheet = await animation(5, new AbortController().signal, 120);

  const result = await sheet.encode(Buffer.from(png, 'base64'));

  assert.deepEqual(result, gif);

  assert.deepEqual(calls[1], [
    'png:-',
    '-extent',
    '12x8',
    '-crop',
    '4x4',
    '+repage',
    '-delete',
    '5--1',
    '-set',
    'delay',
    '12',
    '-set',
    'dispose',
    'background',
    '-loop',
    '0',
    'gif:-',
  ]);
});

test('uses all 16 cells for the longest animation with 180 ms default delay', async t => {
  const calls = encoder(t);
  const sheet = await animation(16, new AbortController().signal);

  await sheet.encode(Buffer.from(png, 'base64'));

  assert.equal(calls[1]?.includes('-delete'), false);
  assert.match(calls[1]?.join(' ') ?? '', /-crop 3x2 .*delay 18/u);
});

test('explains a missing encoder before sending a generation request', async t => {
  const task = await fixture(t);
  const post = t.mock.method(task.client, 'post');
  encoder(t, Object.assign(new Error('missing'), {code: 'ENOENT'}));

  await assert.rejects(execute({frames: 2, prompt: 'wave'}, task), /ImageMagick/u);

  assert.equal(post.mock.callCount(), 0);
});

test('surfaces encoder errors', async t => {
  encoder(t, new Error('Permission denied'));

  await assert.rejects(animation(2, new AbortController().signal), /Permission denied/u);
});

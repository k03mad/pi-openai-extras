import assert from 'node:assert/strict';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import paths from 'node:path';
import {test} from 'node:test';

import {execute} from '../../app/image/tool.ts';

import {encoder, fixture, gif, png} from './fixture.ts';

const prompt = 'Draw a waving fox';

test('generates a PNG in the working directory with a turn ID and inline preview', async t => {
  const task = await fixture(t);
  const post = t.mock.method(task.client, 'post');

  const result = await execute({prompt}, task);

  const [text, preview] = result.content;
  assert.equal(text?.type, 'text');
  assert.equal(paths.dirname(text.text), task.ctx.cwd);
  assert.equal(paths.extname(text.text), '.png');
  assert.equal(await readFile(text.text, 'base64'), png);
  assert.deepEqual(preview, {type: 'image', data: png, mimeType: 'image/png'});
  const [path, body, headers] = post.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/codex/images/generations');

  assert.deepEqual(body, {
    model: 'gpt-image-2',
    prompt,
    quality: 'auto',
    size: 'auto',
    background: 'opaque',
  });

  assert.match(headers?.['x-codex-image-turn-id'] ?? '', /^[\da-f-]{36}$/u);
});

test('edits local references in order using their bytes, preserving PNG options', async t => {
  const task = await fixture(t);
  const post = t.mock.method(task.client, 'post');
  await writeFile(paths.join(task.ctx.cwd, 'fox.jpg'), png, 'base64');
  await writeFile(paths.join(task.ctx.cwd, 'scarf'), '/9j/', 'base64');

  await execute(
    {
      prompt,
      images: ['fox.jpg', 'scarf'],
      transparent: true,
      size: '1536x1024',
      quality: 'high',
      output: 'out.png',
    },
    task,
  );

  const [path, body] = post.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/codex/images/edits');

  assert.deepEqual(body, {
    model: 'gpt-image-2',
    prompt,
    quality: 'high',
    size: '1536x1024',
    background: 'transparent',
    images: [
      {image_url: `data:image/png;base64,${png}`},
      {image_url: 'data:image/jpeg;base64,/9j/'},
    ],
  });

  assert.equal(await readFile(paths.join(task.ctx.cwd, 'out.png'), 'base64'), png);
});

test('requests a single sprite sheet and returns the GIF path and static PNG preview', async t => {
  const task = await fixture(t);
  const post = t.mock.method(task.client, 'post');
  encoder(t);

  const {content} = await execute({prompt, frames: 2, output: 'fox.gif'}, task);

  assert.equal(post.mock.callCount(), 1);
  const body = post.mock.calls[0]?.arguments[1] as {prompt: string; size: string};
  assert.match(body.prompt, /2-frame.*2-column by 1-row/u);
  assert.equal(body.prompt.endsWith(prompt), true);
  assert.equal(body.size, '1536x768');
  const path = paths.join(task.ctx.cwd, 'fox.gif');
  assert.deepEqual(await readFile(path), gif);
  assert.deepEqual(content[0], {type: 'text', text: path});
  assert.equal(content[1]?.type, 'image');
  assert.equal(content[1].mimeType, 'image/png');
  assert.match(content[1].data, /^iVBOR/u);
});

test('never replaces an existing output', async t => {
  const task = await fixture(t);
  const output = paths.join(task.ctx.cwd, 'fox.png');
  await writeFile(output, 'keep');

  await assert.rejects(execute({prompt, output}, task), {code: 'EEXIST'});

  assert.equal(await readFile(output, 'utf8'), 'keep');
});

for (const options of [
  {prompt: ' '},
  {images: []},
  {images: Array.from({length: 6}, () => 'fox.png')},
  {recent: 6},
  {frames: 1},
  {frames: 17},
  {frames: 3.5},
  {frames: 4, delay: 0},
  {frames: 2, delay: 45},
  {delay: 180},
  {frames: 4, size: 'auto'},
  {output: 'fox.gif'},
  {frames: 2, output: 'fox.png'},
]) {
  test(`rejects ${JSON.stringify(options)} before generation`, async t => {
    const task = await fixture(t);
    const post = t.mock.method(task.client, 'post');

    await assert.rejects(
      execute({prompt, ...options}, task),
      /Invalid image|Use size|Output must/u,
    );

    assert.equal(post.mock.callCount(), 0);
  });
}

for (const [label, result] of [
  ['missing data', {}],
  ['unexpected file type', {data: [{b64_json: gif.toString('base64')}]}],
  ['truncated PNG', {data: [{b64_json: png.slice(0, 20)}]}],
] as const) {
  test(`rejects ${label} without writing a file`, async t => {
    const task = await fixture(t);
    task.client.post = (): Promise<Response> => Promise.resolve(Response.json(result));

    await assert.rejects(execute({prompt}, task), /PNG|decode/u);

    assert.deepEqual(await readdir(task.ctx.cwd), []);
  });
}

test('does not save a result received after cancellation', async t => {
  const task = await fixture(t);
  const controller = new AbortController();
  task.signal = controller.signal;

  task.client.post = (): Promise<Response> => {
    controller.abort();
    return Promise.resolve(Response.json({data: [{b64_json: png}]}));
  };

  await assert.rejects(execute({prompt}, task), {name: 'AbortError'});

  assert.deepEqual(await readdir(task.ctx.cwd), []);
});

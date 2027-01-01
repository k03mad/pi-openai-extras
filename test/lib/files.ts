import assert from 'node:assert/strict';
import {readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import {download, provide, readLocal, save} from '../../app/lib/files.ts';
import type {Task} from '../../app/lib/types.ts';
import {directory} from '../helpers.ts';

const data = Buffer.from('binary');
const {signal} = new AbortController();

test('creates a new private file relative to the project', async t => {
  const cwd = await directory(t);

  const file = await save({cwd} as ExtensionContext, data, 'wav');

  assert.equal(path.dirname(file), cwd);
  assert.equal(path.extname(file), '.wav');
  const info = await stat(file);
  assert.equal(info.mode.toString(8).slice(-3), '600');

  assert.deepEqual(
    await readLocal({cwd} as ExtensionContext, path.basename(file), data.length),
    data,
  );
});

test('does not overwrite existing output', async t => {
  const cwd = await directory(t);
  const file = path.join(cwd, 'taken.wav');
  await writeFile(file, 'original');

  await assert.rejects(save({cwd} as ExtensionContext, data, 'wav', 'taken.wav'), {code: 'EEXIST'});

  assert.equal(await readFile(file, 'utf8'), 'original');
});

test('rejects output with the wrong extension', async t => {
  const cwd = await directory(t);

  await assert.rejects(save({cwd} as ExtensionContext, data, 'wav', 'image.png'), /\.wav file/u);
});

for (const length of [0, 20]) {
  test(`rejects ${length} bytes outside the file size limit`, async t => {
    const cwd = await directory(t);
    await writeFile(path.join(cwd, 'audio.wav'), Buffer.alloc(length));

    await assert.rejects(readLocal({cwd} as ExtensionContext, 'audio.wav', 15), /non-empty file/u);
  });
}

for (const url of [
  'invalid',
  'http://test.oaiusercontent.com',
  'https://evil.com',
  'https://test.oaiusercontent.com:4000',
  'https://user:test@data.openai.com',
]) {
  test(`refuses untrusted signed link ${url}`, async t => {
    const http = t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response()));

    await assert.rejects(download(url, signal, 12), /Unexpected OpenAI file host/u);

    assert.equal(http.mock.callCount(), 0);
  });
}

test('aborts downloads that exceed the size limit', async t => {
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(data)));

  await assert.rejects(download('https://test.oaiusercontent.com', signal, 1), /size limit/u);
});

test('reports failed downloads without including signed URLs', async t => {
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(null, {status: 404})));

  await assert.rejects(download('https://test.oaiusercontent.com/?sig=secret', signal, 10), {
    message: 'Download failed (HTTP 404)',
  });
});

for (const failure of ['file_id', 'upload', 'download_url']) {
  test(`rejects upload failure: ${failure}`, async t => {
    const client = {
      post: (): Promise<Response> =>
        Promise.resolve(
          Response.json({
            file_id: failure === 'file_id' ? 'bad' : 'file_1',
            upload_url: 'https://test.oaiusercontent.com',
            download_url: 'http://example.org',
          }),
        ),
    };

    t.mock.method(globalThis, 'fetch', () =>
      Promise.resolve(new Response(null, {status: failure === 'upload' ? 403 : 201})),
    );

    await assert.rejects(
      provide(
        {client, signal} as unknown as Task,
        'file.mp4',
        'video/mp4',
        data,
        'video_understanding.get_metadata',
      ),
      /Invalid OpenAI file ID|Upload failed|Unexpected OpenAI file host/u,
    );
  });
}

import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';

import type {McpResult, Task} from '../../app/lib/types.ts';
import {execute} from '../../app/media/tool.ts';

import {bytes, completed, fixture, stream} from './fixture.ts';

const args = {mode: 'video', path: 'clip.mp4'} as const;
const metadata = {source_ref: 'sediment://file_video', duration_seconds: 10, has_audio: true};
const frame = {type: 'image', mimeType: 'image/jpeg', data: 'YWJj'};
const audio = {type: 'audio', mimeType: 'audio/wav', data: 'ZGVm'};
const upload = 'https://test.oaiusercontent.com/upload';
const download = 'https://test.oaiusercontent.com/download';

interface Movie {
  task: Task;
  views: Record<string, unknown>[];
  analyses: unknown[];
  progress: string[];
}

const movie = async (
  t: TestContext,
  file: string,
  meta: McpResult,
  ...pages: McpResult[]
): Promise<Movie> => {
  const task = await fixture(t, file);
  const views: Record<string, unknown>[] = [];
  const analyses: unknown[] = [];
  const progress: string[] = [];

  task.progress = (text): void => {
    progress.push(text);
  };

  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    assert.equal(url.href, upload);
    assert.equal(init.method, 'PUT');
    assert.ok(init.body instanceof Uint8Array);
    assert.deepEqual(Buffer.from(init.body), bytes);
    assert.equal(init.signal, task.signal);
    return Promise.resolve(new Response());
  });

  task.client.post = (endpoint, body): Promise<Response> => {
    if (endpoint === '/files') {
      return Promise.resolve(Response.json({file_id: 'file_1', upload_url: upload}));
    }

    if (endpoint === '/files/file_1/uploaded') {
      return Promise.resolve(Response.json({download_url: download}));
    }

    assert.equal(endpoint, '/codex/responses');
    analyses.push(body);

    return Promise.resolve(
      stream({type: 'response.output_text.delta', delta: 'A moving train.'}, completed),
    );
  };

  task.client.call = (name, params): Promise<McpResult> => {
    if (name === 'video_understanding.get_metadata') {
      assert.deepEqual(params, {
        path: {
          file_id: 'file_1',
          file_name: file,
          mime_type: file.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
          download_url: download,
        },
      });

      return Promise.resolve(meta);
    }

    assert.equal(name, 'video_understanding.video_view');
    views.push(params);
    const page = pages.shift();
    assert.ok(page, 'Unexpected video page request');
    return Promise.resolve(page);
  };

  return {task, views, analyses, progress};
};

test('asks about a bounded MP4 window with all pages in order and no file pointers in analysis or output', async t => {
  const first = {type: 'text', text: JSON.stringify({next_cursor: 'page2', url: download})};
  const second = {type: 'text', text: '{"next_cursor":null}'};

  const {task, views, analyses, progress} = await movie(
    t,
    args.path,
    {content: [], structuredContent: metadata},
    {content: [first, frame]},
    {content: [second, {...frame, data: 'MTIz'}, audio]},
  );

  const result = await execute({...args, start: 2, end: 3.5, fps: 2, prompt: 'What moves?'}, task);

  const view = {
    source_ref: metadata.source_ref,
    modalities: ['frames', 'audio'],
    start: 2,
    end: 3.5,
    fps: 2,
    resolution: 360,
  };

  assert.deepEqual(views, [view, {...view, cursor: 'page2'}]);
  assert.equal(analyses.length, 1);

  assert.partialDeepStrictEqual(analyses[0], {
    input: [
      {
        role: 'user',
        content: [
          {type: 'input_image', image_url: 'data:image/jpeg;base64,YWJj'},
          {type: 'input_image', image_url: 'data:image/jpeg;base64,MTIz'},
          {type: 'input_audio', audio_url: 'data:audio/wav;base64,ZGVm'},
        ],
      },
    ],
  });

  assert.match(JSON.stringify(analyses), /What moves\?/u);
  assert.doesNotMatch(JSON.stringify(analyses), /oaiusercontent|sediment|file_1|page2/u);

  assert.doesNotMatch(
    JSON.stringify([result, progress]),
    /oaiusercontent|sediment|base64|YWJj|ZGVm/u,
  );

  assert.deepEqual(result.content, [
    {type: 'text', text: 'Video 2–3.5s of 10s, 2 fps, with audio\n\nA moving train.'},
  ]);
});

test('samples a silent WebM through its full duration using the upload pointer when source_ref is null', async t => {
  const file = 'clip.webm';
  const structuredContent = {...metadata, has_audio: false, source_ref: null};
  const {task, views} = await movie(t, file, {content: [], structuredContent}, {content: [frame]});

  const result = await execute({mode: 'video', path: file}, task);

  assert.deepEqual(views, [
    {
      source_ref: 'sediment://file_1',
      modalities: ['frames'],
      start: 0,
      end: 10,
      fps: 1,
      resolution: 360,
    },
  ]);

  assert.match(JSON.stringify(result), /no audio track/u);
});

test('does not expose raw upload response fragments on JSON errors', async t => {
  const {task} = await movie(t, args.path, {content: []});
  task.client.post = (): Promise<Response> => Promise.resolve(new Response(`${upload}?sig=secret`));

  await assert.rejects(execute(args, task), {message: 'Invalid OpenAI media response'});
});

for (const options of [
  {start: -1},
  {fps: 0},
  {fps: 61},
  {fps: Number.NaN},
  {end: Infinity},
  {start: 1, end: 1},
  {end: 61},
  {end: 10, fps: 7},
]) {
  test(`rejects invalid window ${JSON.stringify(options)} before upload`, async t => {
    const task = await fixture(t, args.path);

    await assert.rejects(execute({...args, ...options}, task), /Video start|Video end|too large/u);
  });
}

for (const [options, error] of [
  [{start: 10}, /exceeds the duration/u],
  [{end: 10.1}, /exceeds the duration/u],
  [{fps: 7}, /too large/u],
] as const) {
  test(`does not truncate or issue an out-of-range view for ${JSON.stringify(options)}`, async t => {
    const {task, views} = await movie(t, args.path, {content: [], structuredContent: metadata});

    await assert.rejects(execute({...args, ...options}, task), error);

    assert.deepEqual(views, []);
  });
}

for (const meta of [
  {content: []},
  {content: [], structuredContent: {...metadata, duration_seconds: 0}},
  {content: [], structuredContent: {...metadata, source_ref: download}},
  {content: [], structuredContent: {...metadata, has_audio: 'true'}},
]) {
  test(`rejects invalid metadata ${JSON.stringify(meta)} without disclosing it`, async t => {
    const {task} = await movie(t, args.path, meta);

    await assert.rejects(execute(args, task), {message: 'Invalid video metadata'});
  });
}

const cursor = {type: 'text', text: '{"next_cursor":"repeat"}'};
const largeFrame = {...frame, data: 'A'.repeat(1024 * 1024)};

for (const [name, content, error] of [
  ['no frames', [audio], /missing requested/u],
  ['no audio', [frame], /missing requested/u],
  ['missing frame data', [{type: 'image'}, audio], /Invalid media/u],
  ['invalid base64', [frame, {...audio, data: download}], /Invalid media/u],
  ['wrong MIME', [{...frame, mimeType: 'audio/mpeg'}, audio], /Invalid media/u],
  ['too many frames', Array.from({length: 61}, () => frame), /too large/u],
  ['too much data', Array.from({length: 33}, () => largeFrame), /too large/u],
  ['invalid cursor', [{type: 'text', text: '{"next_cursor":123}'}], /Invalid video cursor/u],
  [
    'invalid pagination data',
    [{type: 'text', text: 'next_cursor: secret'}],
    /Invalid OpenAI media response/u,
  ],
] as const) {
  test(`does not submit a video sample with ${name}`, async t => {
    const {task, analyses} = await movie(
      t,
      args.path,
      {content: [], structuredContent: metadata},
      {content: [...content]},
    );

    await assert.rejects(execute(args, task), error);

    assert.deepEqual(analyses, []);
  });
}

test('stops pagination on a cursor repeated across text and structured content', async t => {
  const {task, views} = await movie(
    t,
    args.path,
    {content: [], structuredContent: metadata},
    {content: [cursor, frame]},
    {content: [frame, audio], structuredContent: {next_cursor: 'repeat'}},
  );

  await assert.rejects(execute(args, task), /pagination sequence/u);

  assert.equal(views.length, 2);
});

test('does not send video frames for analysis after cancellation', async t => {
  const {task, analyses} = await movie(
    t,
    args.path,
    {content: [], structuredContent: metadata},
    {content: [frame, audio]},
  );

  const controller = new AbortController();
  const {call} = task.client;
  task.signal = controller.signal;

  task.client.call = async (name, params): Promise<McpResult> => {
    const result = await call(name, params);

    if (name === 'video_understanding.video_view') {
      controller.abort();
    }

    return result;
  };

  await assert.rejects(execute(args, task), {name: 'AbortError'});

  assert.deepEqual(analyses, []);
});

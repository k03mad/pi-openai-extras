import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type Mock, test, type TestContext} from 'node:test';

import type {Client, Task} from '../../app/lib/types.ts';
import {execute} from '../../app/sound/tool.ts';

const clip = {prompt: 'Two key clicks', seconds: 3.2, output: 'clicks.wav'};
const audioUrl = 'https://files.openai.com/clip?sig=private';
const stateUrl = 'https://files.openai.com/state?sig=private';
const wav = 'RIFF0000WAVEdata';
const state = 'signed state';

const completed = {
  content: [
    {type: 'text', text: 'Private receipt'},
    {type: 'resource_link', mimeType: 'audio/wav', _meta: {'openai/downloadUrl': audioUrl}},
    {
      type: 'resource_link',
      mimeType: 'application/octet-stream',
      _meta: {'openai/downloadUrl': stateUrl},
    },
  ],
};

interface Fixture {
  task: Task;
  call: Mock<Client['call']>;
  session: string;
  cwd: string;
}

const setup = async (t: TestContext): Promise<Fixture> => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'sound-test-'));
  t.after(() => rm(cwd, {force: true, recursive: true}));
  const session = path.join(cwd, 'session');
  await mkdir(session);
  t.mock.property(process, 'env', {...process.env, PI_SESSION_TEMP: session});
  const call = t.mock.fn<Client['call']>(() => Promise.resolve(completed));

  t.mock.method(globalThis, 'fetch', (url: URL) => {
    assert.ok([audioUrl, stateUrl].includes(url.href));
    return Promise.resolve(new Response(url.href === audioUrl ? wav : state));
  });

  const task: Task = {
    ctx: {cwd} as Task['ctx'],
    signal: new AbortController().signal,
    progress: t.mock.fn(),
    client: {call, post: t.mock.fn<Client['post']>()},
  };

  return {task, call, session, cwd};
};

test('saves the requested WAV and a private matching state under the session directory', async t => {
  const {task, call, cwd, session} = await setup(t);

  const result = await execute(clip, task);

  assert.deepEqual(
    call.mock.calls.map(c => c.arguments),
    [['sound.generate_audio', {caption: {description: clip.prompt}, seconds: 3.2}]],
  );

  const [dir] = await readdir(session);
  assert.ok(dir);
  const sidecar = path.join(session, dir, 'state.dat');
  const output = path.join(cwd, 'clicks.wav');
  assert.equal(await readFile(output, 'utf8'), wav);
  assert.equal(await readFile(sidecar, 'utf8'), state);
  const file = await stat(sidecar);
  const folder = await stat(path.dirname(sidecar));
  assert.equal(file.mode % 0o1000, 0o600);
  assert.equal(folder.mode % 0o1000, 0o700);

  assert.deepEqual(result, {
    content: [
      {type: 'text', text: `WAV: ${output}\nPrivate source_state (do not share): ${sidecar}`},
    ],
    details: undefined,
  });
});

test('uses a private temporary directory when there is no session temp', async t => {
  const {task} = await setup(t);
  delete process.env['PI_SESSION_TEMP'];

  const result = await execute({prompt: 'Rain ambience', seconds: 0.3}, task);

  const [block] = result.content;
  assert.equal(block?.type, 'text');
  const sidecar = block.text.split('do not share): ')[1];
  assert.ok(sidecar);
  const dir = path.dirname(sidecar);
  assert.equal(path.dirname(dir), path.resolve(tmpdir()));
  assert.match(path.basename(dir), /^pi-sound-\w+$/);
  t.after(() => rm(dir, {recursive: true}));
  assert.equal(await readFile(sidecar, 'utf8'), state);
  assert.match(block.text, /openai-[\w-]+\.wav/);
});

test('lists synthetic VoiceCaster choices without generating or creating a voice', async t => {
  const {task, call} = await setup(t);
  const catalog = {voices: [{voice_id: 'voice_A', description: 'Clear'}]};

  call.mock.mockImplementation(() =>
    Promise.resolve({
      content: [{type: 'text', text: JSON.stringify(catalog)}],
    }),
  );

  const result = await execute({list_voices: true}, task);

  assert.deepEqual(
    call.mock.calls.map(c => c.arguments),
    [['sound.list_voices', {source: 'voicecaster'}]],
  );

  assert.match(JSON.stringify(result), /voice_A.*Clear/);
});

test('uses the selected voice with timed new speech for later continuation', async t => {
  const {task, call} = await setup(t);

  await execute(
    {prompt: 'Read slowly', seconds: 5, transcript: 'One.\r\nTwo.', voice_id: 'voice_A'},
    task,
  );

  assert.deepEqual(
    call.mock.calls.map(c => c.arguments),
    [
      [
        'sound.extend_audio',
        {
          caption: {description: 'Read slowly'},
          seconds: 5,
          voice_id: 'voice_A',
          transcript: [{text: 'One.\nTwo.', start: 0, end: 5}],
        },
      ],
    ],
  );
});

test('uploads only the signed state to continue a clip, without exposing upload credentials', async t => {
  const {task, call, cwd} = await setup(t);
  await writeFile(path.join(cwd, 'earlier.dat'), 'prior signed state');
  const upload = 'https://files.openai.com/upload?sig=private';
  const download = 'https://files.openai.com/download?sig=private';

  task.client.post = (endpoint): Promise<Response> =>
    Promise.resolve(
      Response.json(
        endpoint === '/files'
          ? {file_id: 'file_audio', upload_url: upload}
          : {download_url: download},
      ),
    );

  const put = t.mock.method(
    globalThis,
    'fetch',
    (url: URL, init: RequestInit) => {
      assert.equal(url.href, upload);
      assert.equal(init.method, 'PUT');
      assert.deepEqual(init.body, new TextEncoder().encode('prior signed state'));
      return Promise.resolve(new Response());
    },
    {times: 1},
  );

  const result = await execute({...clip, source_state: 'earlier.dat'}, task);

  assert.equal(put.mock.calls[0]?.arguments[1]?.method, 'PUT');

  assert.deepEqual(
    call.mock.calls.map(c => c.arguments),
    [
      [
        'sound.extend_audio',
        {
          caption: {description: clip.prompt},
          seconds: clip.seconds,
          source_state: {
            file_id: 'file_audio',
            download_url: download,
            file_name: 'earlier.dat',
            mime_type: 'application/octet-stream',
          },
        },
      ],
    ],
  );

  assert.doesNotMatch(JSON.stringify(result), /sig=private|https:|file_audio/);
});

for (const [label, args, expected] of [
  ['listing with a prompt', {list_voices: true, prompt: 'Sound'}, /alone/],
  ['missing prompt', {seconds: 1}, /prompt/],
  ['missing duration', {prompt: 'Sound'}, /seconds/],
  ['negative duration', {...clip, seconds: -1}, /seconds/],
  ['excessive duration', {...clip, seconds: 181}, /seconds/],
  ['fractional tenths', {...clip, seconds: 0.15}, /increments/],
  ['speech without a voice', {...clip, transcript: 'Hey'}, /voice_id/],
  ['voice without speech', {...clip, voice_id: 'voice_A'}, /transcript/],
  [
    'two sources',
    {...clip, voice_id: 'voice_A', transcript: 'Hey', source_state: 'clip.dat'},
    /without source_state/,
  ],
  ['a WAV as state', {...clip, source_state: 'clip.wav'}, /signed Sound/],
] as const) {
  test(`rejects ${label} before generation`, async t => {
    const {task, call} = await setup(t);

    await assert.rejects(execute(args, task), expected);

    assert.equal(call.mock.callCount(), 0);
  });
}

test('does not start a generation if already cancelled', async t => {
  const {task, call} = await setup(t);
  task.signal = AbortSignal.abort();

  await assert.rejects(execute(clip, task), {name: 'AbortError'});

  assert.equal(call.mock.callCount(), 0);
});

test('does not regenerate on an MCP failure', async t => {
  const {task, call} = await setup(t);
  call.mock.mockImplementation(() => Promise.reject(new Error('MCP failed')));

  await assert.rejects(execute(clip, task), /MCP failed/);

  assert.equal(call.mock.callCount(), 1);
});

test('refuses untrusted download hosts without exposing the URL or regenerating', async t => {
  const {task, call, session, cwd} = await setup(t);
  const url = 'https://files.openai.com.example.org/?sig=secret';

  call.mock.mockImplementation(() =>
    Promise.resolve({
      content: [
        {type: 'resource_link', name: 'clip.wav', _meta: {'openai/downloadUrl': url}},
        {type: 'resource_link', name: 'clip.dat', _meta: {'openai/downloadUrl': stateUrl}},
      ],
    }),
  );

  await assert.rejects(execute(clip, task), {message: 'Unexpected OpenAI file host'});

  assert.equal(call.mock.callCount(), 1);
  assert.deepEqual(await readdir(cwd), ['session']);
  assert.deepEqual(await readdir(session), []);
});

test('does not overwrite a WAV or leave an orphaned state when saving fails', async t => {
  const {task, session, cwd} = await setup(t);
  const file = path.join(cwd, clip.output);
  await writeFile(file, 'original');

  await assert.rejects(execute(clip, task), {code: 'EEXIST'});

  assert.equal(await readFile(file, 'utf8'), 'original');
  assert.deepEqual(await readdir(session), []);
});

for (const [label, audio, data] of [
  ['non-audio response', 'html', state],
  ['non-WAV RIFF', 'RIFF0000WEBP', state],
  ['empty state', wav, ''],
] as const) {
  test(`writes neither file after downloading ${label}`, async t => {
    const {task, session, cwd} = await setup(t);

    t.mock.method(globalThis, 'fetch', (url: URL) =>
      Promise.resolve(new Response(url.href === audioUrl ? audio : data)),
    );

    await assert.rejects(execute(clip, task), /invalid audio/);

    assert.deepEqual(await readdir(cwd), ['session']);
    assert.deepEqual(await readdir(session), []);
  });
}

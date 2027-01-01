import assert from 'node:assert/strict';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import {execute} from '../../app/media/tool.ts';

import {bytes, completed, fixture, stream} from './fixture.ts';

for (const [ext, mime] of [
  ['wav', 'audio/wav'],
  ['mp3', 'audio/mpeg'],
  ['m4a', 'audio/mp4'],
  ['webm', 'audio/webm'],
] as const) {
  test(`transcribes ${ext} as a named multipart file without running analysis`, async t => {
    const file = `recording.${ext}`;
    const task = await fixture(t, file);

    task.client.post = async (endpoint, body): Promise<Response> => {
      assert.equal(endpoint, '/transcribe');
      assert.ok(body instanceof FormData);
      assert.deepEqual([...body.keys()], ['file']);
      const part = body.get('file');
      assert.ok(part instanceof File);
      assert.equal(part.name, `audio.${ext}`);
      assert.equal(part.type, mime);
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes);
      return Response.json({text: 'One\nTwo.'});
    };

    const result = await execute({mode: 'transcribe', path: file}, task);

    assert.deepEqual(result, {content: [{type: 'text', text: 'One\nTwo.'}], details: undefined});
  });
}

test('asks Astra about an audio file without exposing its path or returning media', async t => {
  const task = await fixture(t, 'personal.WAV');

  task.client.post = (endpoint, body, headers): Promise<Response> => {
    assert.equal(endpoint, '/codex/responses');

    assert.deepEqual(headers, {
      'OpenAI-Beta': 'responses=experimental',
      'accept': 'text/event-stream',
    });

    assert.partialDeepStrictEqual(body, {
      model: 'gpt-6.3-astra',
      stream: true,
      store: false,
      input: [
        {
          role: 'user',
          content: [
            {type: 'input_text', text: 'Which instrument?'},
            {type: 'input_audio', audio_url: 'data:audio/wav;base64,AAH/'},
          ],
        },
      ],
    });

    assert.doesNotMatch(JSON.stringify(body), /personal/u);

    return Promise.resolve(
      stream({type: 'response.output_text.delta', delta: 'Guitar'}, completed),
    );
  };

  const result = await execute(
    {mode: 'audio', path: 'personal.WAV', prompt: 'Which instrument?'},
    task,
  );

  assert.deepEqual(result.content, [{type: 'text', text: 'Guitar'}]);
});

test('saves the entire long Unicode transcript without putting a partial result in context', async t => {
  const task = await fixture(t, 'speech.wav');
  const text = 'я'.repeat(26_000);
  task.client.post = (): Promise<Response> => Promise.resolve(Response.json({text}));

  const result = await execute({mode: 'transcribe', path: 'speech.wav'}, task);

  const files = await readdir(task.ctx.cwd);
  const saved = files.find(file => file.endsWith('.txt'));
  assert.ok(saved);
  const full = path.join(task.ctx.cwd, saved);
  assert.equal(await readFile(full, 'utf8'), text);
  assert.deepEqual(result.content, [{type: 'text', text: `Full text saved to ${full}`}]);
});

test('returns short text and its requested output location', async t => {
  const task = await fixture(t, 'speech.mp3');
  task.client.post = (): Promise<Response> => Promise.resolve(Response.json({text: 'Hello!'}));

  const result = await execute(
    {mode: 'transcribe', path: 'speech.mp3', output: 'speech.txt'},
    task,
  );

  const output = path.join(task.ctx.cwd, 'speech.txt');
  assert.equal(await readFile(output, 'utf8'), 'Hello!');

  assert.deepEqual(result.content, [
    {type: 'text', text: `Hello!\n\nFull text saved to ${output}`},
  ]);
});

test('leaves an existing output file intact', async t => {
  const task = await fixture(t, 'speech.mp3');
  const output = path.join(task.ctx.cwd, 'speech.txt');
  await writeFile(output, 'existing');
  task.client.post = (): Promise<Response> => Promise.resolve(Response.json({text: 'replacement'}));

  await assert.rejects(execute({mode: 'transcribe', path: 'speech.mp3', output}, task), {
    code: 'EEXIST',
  });

  assert.equal(await readFile(output, 'utf8'), 'existing');
});

for (const body of ['{"text":"  "}', '{"text":123}']) {
  test(`rejects invalid transcription ${body} without including it in errors`, async t => {
    const task = await fixture(t, 'speech.wav');
    task.client.post = (): Promise<Response> => Promise.resolve(new Response(body));

    await assert.rejects(execute({mode: 'transcribe', path: 'speech.wav'}, task), {
      message: 'Transcription returned no text',
    });
  });
}

for (const [args, error] of [
  [{mode: 'audio', path: 'speech.mp4'}, /Audio requires/u],
  [{mode: 'video', path: 'clip.mov'}, /Video requires/u],
  [{mode: 'transcribe', path: 'speech.wav', prompt: 'Question'}, /does not accept/u],
  [{mode: 'audio', path: 'speech.wav', start: 0}, /Only video/u],
  [{mode: 'transcribe', path: 'speech.wav', end: 1}, /Only video/u],
  [{mode: 'audio', path: 'speech.wav', fps: 1}, /Only video/u],
  [{mode: 'audio', path: 'speech.wav', output: 'speech.wav'}, /must be a .txt/u],
] as const) {
  test(`rejects ${JSON.stringify(args)} before sending media`, async t => {
    const task = await fixture(t, args.path);

    await assert.rejects(execute(args, task), error);
  });
}

test('stops before reading a file when already cancelled', async t => {
  const task = await fixture(t, 'speech.wav');
  task.signal = AbortSignal.abort();

  await assert.rejects(execute({mode: 'audio', path: 'missing.wav'}, task), {name: 'AbortError'});
});

test('does not save a result received after cancellation', async t => {
  const task = await fixture(t, 'speech.wav');
  const controller = new AbortController();
  task.signal = controller.signal;

  task.client.post = (): Promise<Response> => {
    controller.abort();
    return Promise.resolve(Response.json({text: 'Hello'}));
  };

  await assert.rejects(
    execute({mode: 'transcribe', path: 'speech.wav', output: 'speech.txt'}, task),
    {name: 'AbortError'},
  );

  assert.deepEqual(await readdir(task.ctx.cwd), ['speech.wav']);
});

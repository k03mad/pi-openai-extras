import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import timers from 'node:timers/promises';

import type {McpResult, Task} from '../../app/lib/types.ts';
import {audioLinks, voices} from '../../app/sound/result.ts';

const receipt = {status: 'pending', task_id: `ag_${'a'.repeat(32)}`};
const wav = {type: 'resource_link', name: 'clip.wav', _meta: {'openai/downloadUrl': 'wav'}};
const dat = {type: 'resource_link', name: 'clip.dat', _meta: {'openai/downloadUrl': 'dat'}};
const ready = {content: [dat, wav]};

const task = (t: TestContext, call: Task['client']['call']): Task => ({
  ctx: {} as Task['ctx'],
  signal: new AbortController().signal,
  client: {call, post: t.mock.fn()},
  progress: t.mock.fn(),
});

for (const [label, fields, milliseconds] of [
  ['poll delay', {poll_after_seconds: 7}, 7000],
  ['minimum delay', {retry_after_seconds: 0}, 5000],
  ['check delay', {check_after_seconds: 9}, 9000],
  ['default delay', {}, 30_000],
] as const) {
  test(`polls only the pending Sound task after the ${label}`, async t => {
    const call = t.mock.fn<Task['client']['call']>(() => Promise.resolve(ready));
    const wait = t.mock.method(timers, 'setTimeout', () => Promise.resolve());
    const pending = {content: [{type: 'text', text: JSON.stringify({...receipt, ...fields})}]};
    const current = task(t, call);

    const result = await audioLinks(pending, current);

    assert.deepEqual(wait.mock.calls[0]?.arguments, [
      milliseconds,
      undefined,
      {signal: current.signal},
    ]);

    assert.deepEqual(
      call.mock.calls.map(c => c.arguments),
      [['sound.get_audio_result', {task_id: receipt.task_id}]],
    );

    assert.deepEqual(result, {audioUrl: 'wav', stateUrl: 'dat'});
  });
}

test('matches WAV and DAT by filename when both links have a generic MIME type', async t => {
  const content = [wav, dat].map(link => ({...link, mimeType: 'application/octet-stream'}));

  const result = await audioLinks({content}, task(t, t.mock.fn()));

  assert.deepEqual(result, {audioUrl: 'wav', stateUrl: 'dat'});
});

test('cancellation interrupts the pending delay without polling', async t => {
  const controller = new AbortController();
  const call = t.mock.fn<Task['client']['call']>();
  const current = {...task(t, call), signal: controller.signal};

  const result = audioLinks({content: [], structuredContent: receipt}, current);
  controller.abort();

  await assert.rejects(result, {name: 'AbortError'});
  assert.equal(call.mock.callCount(), 0);
});

test('stops polling when the task fails', async t => {
  t.mock.method(timers, 'setTimeout', () => Promise.resolve());
  const call = t.mock.fn<Task['client']['call']>(() => Promise.reject(new Error('Task failed')));

  await assert.rejects(
    audioLinks({content: [], structuredContent: receipt}, task(t, call)),
    /Task failed/,
  );

  assert.equal(call.mock.callCount(), 1);
});

test('bounds repeated pending receipts without exposing the task ID', async t => {
  t.mock.method(timers, 'setTimeout', () => Promise.resolve());
  const pending = {content: [], structuredContent: receipt};
  const call = t.mock.fn<Task['client']['call']>(() => Promise.resolve(pending));

  await assert.rejects(audioLinks(pending, task(t, call)), {
    message: 'Sound is still pending. Do not start another generation.',
  });

  assert.equal(call.mock.callCount(), 10);
});

for (const [label, fields] of [
  ['missing task ID', {task_id: undefined}],
  ['invalid task ID', {task_id: 'secret'}],
  ['invalid delay', {poll_after_seconds: 'never'}],
  ['excessive delay', {poll_after_seconds: 121}],
] as const) {
  test(`does not poll a pending receipt with ${label}`, async t => {
    const call = t.mock.fn<Task['client']['call']>();
    const pending = {content: [], structuredContent: {...receipt, ...fields}};

    await assert.rejects(audioLinks(pending, task(t, call)), /pending/);

    assert.equal(call.mock.callCount(), 0);
  });
}

for (const [label, content] of Object.entries({
  'no audio': [dat],
  'no state': [wav],
  'ambiguous pair': [wav, dat, dat],
  'missing WAV URL': [{...wav, _meta: {}}, dat],
  'missing state URL': [wav, {...dat, _meta: {}}],
  'same URL': [wav, {...dat, _meta: wav._meta}],
  'unlinked audio': [{...wav, type: 'text'}, dat],
  'non-object metadata': [{type: 'text', text: 'null'}],
})) {
  test(`rejects a Sound result with ${label}`, async t => {
    await assert.rejects(
      audioLinks({content}, task(t, t.mock.fn())),
      /matching continuation state/,
    );
  });
}

test('shows only catalog IDs and untrusted descriptions, not private response fields', () => {
  const result: McpResult = {
    content: [],
    structuredContent: {
      voices: [
        {voice_id: 'voice_A-1', description: 'Warm, soft', token: 'secret'},
        {voice_id: 'voice_B', description: {url: 'secret'}},
        {voice_id: 'voice_C', description: 'Listen: https://files.openai.com/?sig=secret'},
        {voice_id: 'voice_D', description: receipt.task_id},
        {voice_id: 'voice_E', description: 'Bearer secret'},
        {voice_id: 'not an ID'},
        null,
      ],
    },
  };

  const catalog = voices(result);

  assert.match(catalog, /untrusted/);

  assert.deepEqual(JSON.parse(catalog.slice(catalog.indexOf('\n'))), [
    {voice_id: 'voice_A-1', description: 'Warm, soft'},
    {voice_id: 'voice_B', description: ''},
    {voice_id: 'voice_C', description: ''},
    {voice_id: 'voice_D', description: ''},
    {voice_id: 'voice_E', description: ''},
  ]);
});

test('does not echo unrecognized voice responses', () => {
  assert.throws(() => voices({content: [{type: 'text', text: 'secret'}]}), {
    message: 'Sound returned an invalid voice catalog.',
  });
});

import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import {start} from './helpers.ts';

const ours = (names: string[]): string[] =>
  names.filter(name => name.startsWith('openai_')).toSorted();

const all = ['openai_image', 'openai_media', 'openai_sound'];

for (const provider of ['openai', 'openai-codex']) {
  test(`enables all tools but does not modify requests by default for ${provider}`, async t => {
    const session = await start(t, provider);
    const payload = {text: {verbosity: 'low'}};

    const result = await session.extensionRunner.emitBeforeProviderRequest(payload);

    assert.deepEqual(result, payload);
    assert.deepEqual(ours(session.getActiveToolNames()), all);
    assert.deepEqual(ours(session.getCallableToolNames()), all);
  });

  test(`preserves structured output and sets priority and verbosity for ${provider}`, async t => {
    const session = await start(t, provider, {fast: true, verbosity: 'high'});
    const payload = {input: [], text: {format: {type: 'json_object'}, verbosity: 'low'}};

    const result = await session.extensionRunner.emitBeforeProviderRequest(payload);

    assert.deepEqual(result, {
      input: [],
      text: {...payload.text, verbosity: 'high'},
      service_tier: 'priority',
    });

    assert.equal(payload.text.verbosity, 'low');
  });
}

test('does not register anything in a non-OpenAI chat even with both ChatGPT logins', async t => {
  const session = await start(t, 'anthropic', {fast: true, verbosity: 'high'});

  const result = await session.extensionRunner.emitBeforeProviderRequest({});

  assert.deepEqual(result, {});
  assert.deepEqual(ours(session.getAllTools().map(tool => tool.name)), []);
});

test('applies preferences without enabling tools when only openai is signed in', async t => {
  const session = await start(t, 'openai', {fast: true}, false);

  const result = await session.extensionRunner.emitBeforeProviderRequest({});

  assert.deepEqual(result, {service_tier: 'priority'});
  assert.deepEqual(ours(session.getActiveToolNames()), []);
});

test('removes tools from the model and Code Mode across provider changes and restores only enabled tools', async t => {
  const session = await start(t, 'openai', {tools: {media: false}});
  const previous = session.model;

  const other = session.extensionRunner
    .createContext()
    .modelRegistry.getAvailable()
    .find(item => item.provider === 'anthropic');

  assert.ok(previous && other);
  session.setActiveToolsByName([...session.getActiveToolNames(), 'codemode']);
  assert.deepEqual(ours(session.getCallableToolNames()), ['openai_image', 'openai_sound']);

  await session.setModel(other);
  session.setActiveToolsByName([...session.getActiveToolNames(), ...all]);

  assert.deepEqual(ours(session.getActiveToolNames()), []);
  assert.deepEqual(ours(session.getCallableToolNames()), []);
  assert.equal(session.getActiveToolNames().includes('codemode'), true);

  await session.setModel(previous);

  assert.deepEqual(ours(session.getActiveToolNames()), ['openai_image', 'openai_sound']);
  assert.deepEqual(ours(session.getCallableToolNames()), ['openai_image', 'openai_sound']);
});

test('runs the registered transcription tool with progress and a cancellable request', async t => {
  const session = await start(t);
  const tool = session.getToolDefinition('openai_media');
  assert.ok(tool);
  const {signal} = new AbortController();
  const ctx = session.extensionRunner.createToolContext('transcribe', signal);
  await writeFile(path.join(ctx.cwd, 'recording.wav'), 'audio');

  const http = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json({text: 'hello'})),
  );

  const progress: string[] = [];

  const result = await tool.execute(
    'transcribe',
    {mode: 'transcribe', path: 'recording.wav'},
    signal,
    update => {
      const [block] = update.content;

      if (block?.type === 'text') {
        progress.push(block.text);
      }
    },
    ctx,
  );

  assert.deepEqual(progress, ['Transcribing audio']);
  assert.deepEqual(result.content, [{type: 'text', text: 'hello'}]);
  assert.equal(http.mock.calls[0]?.arguments[0], 'https://chatgpt.com/backend-api/transcribe');
});

test('rejects stale tool handles without a request after shutdown', async t => {
  const session = await start(t);
  const tool = session.getToolDefinition('openai_sound');
  assert.ok(tool);
  const {signal} = new AbortController();
  const ctx = session.extensionRunner.createToolContext('voice', signal);
  const http = t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response()));

  await session.extensionRunner.emit({type: 'session_shutdown', reason: 'quit'});

  await assert.rejects(tool.execute('voice', {list_voices: true}, undefined, undefined, ctx), {
    name: 'AbortError',
  });

  assert.equal(http.mock.callCount(), 0);
});

test('keeps preferences and tools disabled for an invalid config', async t => {
  const session = await start(t, 'openai', {fast: true, tools: {media: 0}});

  const result = await session.extensionRunner.emitBeforeProviderRequest({});

  assert.deepEqual(ours(session.getActiveToolNames()), []);
  assert.deepEqual(result, {});
});

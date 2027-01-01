import assert from 'node:assert/strict';
import {test} from 'node:test';

import {connect, subscription} from '../../app/lib/client.ts';
import {registry} from '../helpers.ts';

const {signal} = new AbortController();
const ok = (): Promise<Response> => Promise.resolve(Response.json({}));

for (const provider of ['openai', 'openai-codex']) {
  test(`uses ChatGPT credentials and no redirects for ${provider}`, async t => {
    const ctx = await registry(t, provider);
    const http = t.mock.method(globalThis, 'fetch', ok);
    const client = await connect(ctx, signal);

    await client.post('/codex/responses', {store: false}, {accept: 'text/event-stream'});

    const [url, request] = http.mock.calls[0]?.arguments ?? [];
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses');
    assert.equal(request?.redirect, 'error');
    const headers = new Headers(request?.headers);
    assert.equal(headers.get('chatgpt-account-id'), 'test-account');
    assert.match(headers.get('authorization') ?? '', /^Bearer a\./u);
    assert.equal(headers.get('accept'), 'text/event-stream');
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(request?.body, '{"store":false}');
  });
}

test('keeps Pi headers but skips null overrides and replaces authorization', async t => {
  const ctx = await registry(t);
  const http = t.mock.method(globalThis, 'fetch', ok);

  t.mock.method(ctx.modelRegistry, 'getApiKeyAndHeaders', () =>
    Promise.resolve({
      ok: true,
      apiKey: 'access',
      headers: {'X-Pi': 'yes', 'X-Removed': null, 'authorization': 'wrong'},
    }),
  );

  const client = await connect(ctx, signal);

  await client.post('/transcribe', new FormData());

  const headers = new Headers(http.mock.calls[0]?.arguments[1]?.headers);
  assert.equal(headers.get('X-Pi'), 'yes');
  assert.equal(headers.has('X-Removed'), false);
  assert.equal(headers.get('Authorization'), 'Bearer access');
});

test('lets fetch add the multipart boundary for transcription', async t => {
  const ctx = await registry(t);
  const http = t.mock.method(globalThis, 'fetch', ok);
  const client = await connect(ctx, signal);
  const form = new FormData();

  await client.post('/transcribe', form);

  const request = http.mock.calls[0]?.arguments[1];
  assert.equal(new Headers(request?.headers).get('content-type'), null);
  assert.equal(request?.body, form);
});

test('does not echo backend errors or signed URL details', async t => {
  const ctx = await registry(t);
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('private', {status: 403})));
  const client = await connect(ctx, signal);

  await assert.rejects(client.post('/codex/images/edits', {}), {
    message: 'OpenAI codex request failed (HTTP 403)',
  });
});

test('does not resolve credentials for other providers', async t => {
  const ctx = await registry(t, 'anthropic');
  const auth = t.mock.method(ctx.modelRegistry, 'getApiKeyAndHeaders');

  await assert.rejects(connect(ctx, signal), /Requires an OpenAI chat/u);

  assert.equal(auth.mock.callCount(), 0);
});

test('does not accept an OpenAI model using an API key', async t => {
  const ctx = await registry(t);
  t.mock.method(ctx.modelRegistry, 'isUsingOAuth', () => false);

  assert.equal(subscription(ctx), undefined);
});

for (const [label, auth] of Object.entries({
  key: {ok: true, apiKey: 'sk-abc'},
  override: {ok: true, apiKey: 'test', baseUrl: 'https://example.com'},
  missing: {ok: false},
})) {
  test(`rejects unexpected credential resolution: ${label}`, async t => {
    const ctx = await registry(t);
    t.mock.method(ctx.modelRegistry, 'getApiKeyAndHeaders', () => Promise.resolve(auth));

    await assert.rejects(connect(ctx, signal), /sign-in unavailable/u);
  });
}

test('checks subscription again before each request', async t => {
  const ctx = await registry(t);
  const client = await connect(ctx, signal);
  t.mock.method(ctx.modelRegistry, 'isUsingOAuth', () => false);
  const http = t.mock.method(globalThis, 'fetch', ok);

  await assert.rejects(client.post('/transcribe', {}), /sign-in changed/u);

  assert.equal(http.mock.callCount(), 0);
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {apps} from '../../app/lib/apps.ts';
import type {Client} from '../../app/lib/types.ts';

const initialize = (): Response =>
  Response.json(
    {jsonrpc: '2.0', id: 1, result: {protocolVersion: '2025-06-18'}},
    {headers: {'mcp-session-id': 'unique'}},
  );

test('negotiates a single Apps session per tool run and reads only matching SSE events', async () => {
  const requests: unknown[] = [];

  const responses = [
    initialize(),
    new Response(null, {status: 204}),
    new Response(
      'event: message\r\ndata: {"id":9,"result":{}}\r\n\r\ndata: {"id":2,"result":{"content":[]}}\n\ndata: [DONE]\n',
    ),
    Response.json({id: 3, result: {content: [{type: 'text', text: 'done'}]}}),
  ];

  const post: Client['post'] = (url, body, headers) => {
    requests.push({url, body, headers: {...headers}});
    const response = responses.shift();
    assert.ok(response);
    return Promise.resolve(response);
  };

  const call = apps(post);

  await call('sound.generate_audio', {});
  const result = await call('sound.get_audio_result', {task_id: 'abc'});

  assert.equal(requests.length, 4);

  assert.deepEqual(requests[3], {
    url: '/ps/mcp',
    body: {
      jsonrpc: '2.0',
      method: 'tools/call',
      id: 3,
      params: {name: 'sound.get_audio_result', arguments: {task_id: 'abc'}},
    },
    headers: {
      'X-OpenAI-Product-Sku': 'codex',
      'Accept': 'application/json, text/event-stream',
      'mcp-session-id': 'unique',
      'mcp-protocol-version': '2025-06-18',
    },
  });

  assert.deepEqual(result, {content: [{type: 'text', text: 'done'}]});
});

for (const [label, payload] of Object.entries({
  wrongId: {id: 99},
  error: {id: 2, error: {message: 'private'}},
  toolError: {id: 2, result: {isError: true, content: [{text: 'private'}]}},
  malformed: {id: 2, result: {content: null}},
})) {
  test(`fails without disclosing response content for ${label}`, async () => {
    const responses = [initialize(), new Response(null, {status: 204}), Response.json(payload)];

    const call = apps(() => {
      const response = responses.shift();
      assert.ok(response);
      return Promise.resolve(response);
    });

    await assert.rejects(
      call('sound.generate_audio', {}),
      /^\w*Error: ChatGPT Apps: (?:tools\/call|sound\.generate_audio) failed$/u,
    );
  });
}

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {execute} from '../../app/media/tool.ts';

import {completed, fixture, stream} from './fixture.ts';

const args = {mode: 'audio', path: 'music.webm'} as const;
const delta = {type: 'response.output_text.delta', delta: 'Partial'};

test('returns only the final message text, not reasoning, unrelated blocks or duplicate deltas', async t => {
  const task = await fixture(t, args.path);

  const output = [
    {type: 'reasoning', content: [{type: 'output_text', text: 'private'}]},
    {
      type: 'message',
      content: [
        {type: 'output_text', text: 'Partial'},
        {type: 'other', text: 'secret'},
        {type: 'output_text', text: ' answer'},
      ],
    },
  ];

  task.client.post = (): Promise<Response> =>
    Promise.resolve(stream(delta, {...completed, response: {output}}));

  const result = await execute(args, task);

  assert.deepEqual(result.content, [{type: 'text', text: 'Partial answer'}]);
});

test('joins only output deltas when the completion has no message body', async t => {
  const task = await fixture(t, args.path);

  task.client.post = (): Promise<Response> =>
    Promise.resolve(
      stream(
        {type: 'response.reasoning_summary_text.delta', delta: 'hidden'},
        delta,
        {...delta, delta: ' answer'},
        completed,
      ),
    );

  const result = await execute(args, task);

  assert.deepEqual(result.content, [{type: 'text', text: 'Partial answer'}]);
});

for (const type of ['response.failed', 'response.incomplete', 'error']) {
  test(`stops on ${type} without exposing private error details or retrying`, async t => {
    const task = await fixture(t, args.path);

    const post = t.mock.fn(() =>
      Promise.resolve(stream(delta, {type, message: 'secret'}, completed)),
    );

    task.client.post = post;

    await assert.rejects(execute(args, task), {message: 'Media analysis failed or was incomplete'});

    assert.equal(post.mock.callCount(), 1);
  });
}

test('does not return partial text when the stream ends before completion', async t => {
  const task = await fixture(t, args.path);
  task.client.post = (): Promise<Response> => Promise.resolve(stream(delta));

  await assert.rejects(execute(args, task), /without completion/u);
});

test('rejects a completion with no text', async t => {
  const task = await fixture(t, args.path);

  task.client.post = (): Promise<Response> =>
    Promise.resolve(stream({...completed, response: {output: [{type: 'message'}]}}));

  await assert.rejects(execute(args, task), /returned no text/u);
});

test('hides malformed event data', async t => {
  const task = await fixture(t, args.path);
  task.client.post = (): Promise<Response> => Promise.resolve(new Response('data: secret'));

  await assert.rejects(execute(args, task), {message: 'Invalid OpenAI media response'});
});

test('rejects a stream event without a type rather than skipping it', async t => {
  const task = await fixture(t, args.path);
  task.client.post = (): Promise<Response> => Promise.resolve(stream({delta: 'secret'}, completed));

  await assert.rejects(execute(args, task), {message: 'Invalid media analysis event'});
});

import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

import type {AgentToolResult} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';

import {download, provide, readLocal, save} from '../lib/files.ts';
import type {McpResult, Task} from '../lib/types.ts';

import {audioLinks, voicePattern, voices} from './result.ts';

export const description =
  'Generate WAV sound effects, ambience, instrumental music or speech. Supports continuation.';

export const parameters = Type.Object(
  {
    list_voices: Type.Optional(Type.Boolean({description: 'Use alone to list available voices.'})),
    prompt: Type.Optional(
      Type.String({
        description:
          'Describe the sound or speech delivery. For continuation describe the entire clip.',
        pattern: /\S/.source,
        maxLength: 4000,
      }),
    ),
    seconds: Type.Optional(
      Type.Number({
        description: 'New audio duration in 0.1s steps. Max 180s including source.',
        minimum: 0.1,
        maximum: 180,
      }),
    ),
    voice_id: Type.Optional(
      Type.String({
        description: 'Synthetic voice for new speech. Requires transcript.',
        pattern: voicePattern,
        maxLength: 256,
      }),
    ),
    transcript: Type.Optional(
      Type.String({
        description: 'New spoken words with optional [delivery directions].',
        pattern: /\S/.source,
        maxLength: 8000,
      }),
    ),
    source_state: Type.Optional(
      Type.String({
        description: 'Signed .dat path for continuation. Omit voice_id.',
        pattern: /\.dat$/.source,
      }),
    ),
    output: Type.Optional(Type.String({description: 'New .wav path.', pattern: /\.wav$/.source})),
  },
  {additionalProperties: false},
);

type Args = Static<typeof parameters>;
const maxStateBytes = 16 * 1024 * 1024;

const generate = async (
  {prompt, seconds, transcript, voice_id, source_state}: Args,
  task: Task,
): Promise<McpResult> => {
  if (
    !prompt?.trim() ||
    !seconds ||
    seconds < 0.1 ||
    seconds > 180 ||
    !Number.isInteger(seconds * 10)
  ) {
    throw new Error('Provide a prompt and seconds in 0.1-second increments.');
  }

  const clip = {caption: {description: prompt}, seconds};

  if (!source_state && !voice_id) {
    if (transcript) {
      throw new Error('Speech requires a voice_id or source_state.');
    }

    return task.client.call('sound.generate_audio', clip);
  }

  if (voice_id && (source_state || !transcript?.trim())) {
    throw new Error('Use voice_id with a transcript and without source_state.');
  }

  const speech = transcript
    ? {transcript: [{text: transcript.replaceAll(/\r\n?/g, '\n'), start: 0, end: seconds}]}
    : {};

  if (!source_state) {
    return task.client.call('sound.extend_audio', {...clip, ...speech, voice_id});
  }

  if (!source_state.endsWith('.dat')) {
    throw new Error('Continuation requires a signed Sound .dat file.');
  }

  const data = await readLocal(task.ctx, source_state, maxStateBytes);
  task.signal.throwIfAborted();

  const file = await provide(
    task,
    source_state,
    'application/octet-stream',
    data,
    'sound.extend_audio',
  );

  task.signal.throwIfAborted();
  return task.client.call('sound.extend_audio', {...clip, ...speech, source_state: file});
};

const text = (value: string): AgentToolResult<undefined> => ({
  content: [{type: 'text', text: value}],
  details: undefined,
});

export const execute = async (args: Args, task: Task): Promise<AgentToolResult<undefined>> => {
  const {client, ctx, signal} = task;
  signal.throwIfAborted();

  if (args.list_voices) {
    if (Object.keys(args).length !== 1) {
      throw new Error('Use list_voices alone.');
    }

    const result = await client.call('sound.list_voices', {source: 'voicecaster'});
    signal.throwIfAborted();
    return text(voices(result));
  }

  const result = await generate(args, task);
  const {audioUrl, stateUrl} = await audioLinks(result, task);

  const [wav, state] = await Promise.all([
    download(audioUrl, signal, 64 * 1024 * 1024),
    download(stateUrl, signal, maxStateBytes),
  ]);

  signal.throwIfAborted();

  if (
    wav.toString('latin1', 0, 4) !== 'RIFF' ||
    wav.toString('latin1', 8, 12) !== 'WAVE' ||
    state.length === 0
  ) {
    throw new Error('Sound returned invalid audio or continuation state.');
  }

  const base = process.env['PI_SESSION_TEMP'] || tmpdir();
  const dir = await mkdtemp(path.resolve(base, 'pi-sound-'));

  try {
    const sidecar = await save(ctx, state, 'dat', path.join(dir, 'state.dat'));
    signal.throwIfAborted();
    const output = await save(ctx, wav, 'wav', args.output);
    return text(`WAV: ${output}\nPrivate source_state (do not share): ${sidecar}`);
  } catch (err) {
    await rm(dir, {recursive: true, force: true});
    throw err;
  }
};

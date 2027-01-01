import path from 'node:path';

import {type AgentToolResult, truncateHead} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';

import {readLocal, save} from '../lib/files.ts';
import type {Task} from '../lib/types.ts';

import {analyze} from './analysis.ts';
import {video} from './video.ts';

export const description = 'Analyze local audio or video, or transcribe speech.';

export const parameters = Type.Object(
  {
    mode: Type.Enum(['audio', 'video', 'transcribe'], {type: 'string'}),
    path: Type.String({
      minLength: 1,
      description: 'Audio: WAV, M4A, MP3, WebM (25 MiB). Video: MP4, WebM (100 MiB).',
    }),
    prompt: Type.Optional(
      Type.String({
        minLength: 1,
        description: 'Analysis question. Not for transcription.',
      }),
    ),
    start: Type.Optional(Type.Number({minimum: 0, description: 'Video start in seconds.'})),
    end: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        description: 'Video end in seconds. Max 60s and 60 frames.',
      }),
    ),
    fps: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        maximum: 60,
        description: 'Video frame rate (default 1).',
      }),
    ),
    output: Type.Optional(
      Type.String({
        minLength: 1,
        description: 'New .txt path.',
      }),
    ),
  },
  {additionalProperties: false},
);

const audioTypes = new Map([
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.mp3', 'audio/mpeg'],
  ['.webm', 'audio/webm'],
]);

const transcribe = async (task: Task, data: Buffer, ext: string, mime: string): Promise<string> => {
  task.progress('Transcribing audio');
  const body = new FormData();
  body.set('file', new Blob([new Uint8Array(data)], {type: mime}), `audio${ext}`);
  const response = await task.client.post('/transcribe', body);
  const result = await response.json();
  task.signal.throwIfAborted();

  if (typeof result?.text !== 'string' || !result.text.trim()) {
    throw new Error('Transcription returned no text');
  }

  return result.text;
};

const processMedia = async (args: Static<typeof parameters>, task: Task): Promise<string> => {
  const ext = path.extname(args.path).toLowerCase();

  if (args.mode === 'video') {
    if (ext !== '.mp4' && ext !== '.webm') {
      throw new Error('Video requires MP4 or WebM');
    }

    return video(args, task, `video/${ext.slice(1)}`);
  }

  if (args.start !== undefined || args.end !== undefined || args.fps !== undefined) {
    throw new Error('Only video supports start, end and fps');
  }

  if (args.mode === 'transcribe' && args.prompt !== undefined) {
    throw new Error('Plain transcription does not accept a prompt. Use audio mode for analysis.');
  }

  const mime = audioTypes.get(ext);

  if (!mime) {
    throw new Error('Audio requires WAV, M4A, MP3 or WebM');
  }

  const data = await readLocal(task.ctx, args.path, 25 * 1024 * 1024);
  task.signal.throwIfAborted();

  if (args.mode === 'transcribe') {
    return transcribe(task, data, ext, mime);
  }

  return analyze(task, args.prompt ?? 'Describe the sounds and any speech in this recording.', [
    {type: 'audio', mimeType: mime, data: data.toString('base64')},
  ]);
};

export const execute = async (
  args: Static<typeof parameters>,
  task: Task,
): Promise<AgentToolResult<undefined>> => {
  task.signal.throwIfAborted();

  if (args.output !== undefined && path.extname(args.output).toLowerCase() !== '.txt') {
    throw new Error('Output must be a .txt file');
  }

  const text = await processMedia(args, task).catch((err: unknown) => {
    task.signal.throwIfAborted();

    // JSON parser errors can include signed URLs or media from the response
    if (err instanceof SyntaxError) {
      throw new TypeError('Invalid OpenAI media response');
    }

    throw err;
  });

  task.signal.throwIfAborted();
  const long = truncateHead(text).truncated;
  let result = text;

  if (long || args.output !== undefined) {
    const file = await save(task.ctx, Buffer.from(text), 'txt', args.output);
    const notice = `Full text saved to ${file}`;
    result = long ? notice : `${text}\n\n${notice}`;
  }

  return {content: [{type: 'text', text: result}], details: undefined};
};

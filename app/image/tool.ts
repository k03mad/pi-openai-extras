import {randomUUID} from 'node:crypto';

import {type AgentToolResult, convertToPng, resizeImage} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';
import {Value} from 'typebox/value';

import {save} from '../lib/files.ts';
import type {Task} from '../lib/types.ts';

import {animation} from './gif.ts';
import {isPng, references} from './references.ts';

export const description = 'Generate or edit PNG images and create animated GIFs.';

export const parameters = Type.Object(
  {
    prompt: Type.String({pattern: /\S/.source}),
    images: Type.Optional(
      Type.Array(Type.String({pattern: /\S/.source}), {
        minItems: 1,
        maxItems: 5,
        description: 'Local paths or public HTTPS URLs. PNG, JPEG, WebP, up to 20 MiB each.',
      }),
    ),
    recent: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 5,
        description: 'Use the last N session images instead of images.',
      }),
    ),
    transparent: Type.Optional(Type.Boolean()),
    quality: Type.Optional(Type.Enum(['auto', 'low', 'medium', 'high'], {type: 'string'})),
    size: Type.Optional(
      Type.String({
        pattern: /^(auto|[1-9]\d{2,3}x[1-9]\d{2,3})$/.source,
        description: 'PNG dimensions, e.g. 1536x1024.',
      }),
    ),
    frames: Type.Optional(
      Type.Integer({minimum: 2, maximum: 16, description: 'Set to generate a looping GIF.'}),
    ),
    delay: Type.Optional(
      Type.Integer({
        minimum: 10,
        maximum: 655_350,
        multipleOf: 10,
        description: 'GIF frame delay in ms (default 180).',
      }),
    ),
    output: Type.Optional(
      Type.String({
        description: 'New .png or .gif path.',
      }),
    ),
  },
  {additionalProperties: false},
);

export const execute = async (
  args: Static<typeof parameters>,
  task: Task,
): Promise<AgentToolResult<undefined>> => {
  const {client, ctx, signal} = task;
  signal.throwIfAborted();

  if (!Value.Check(parameters, args)) {
    throw new Error('Invalid image parameters');
  }

  const {frames, delay, output} = args;
  const ext = frames ? 'gif' : 'png';

  if ((frames && args.size !== undefined) || (!frames && delay)) {
    throw new Error('Use size only for PNG and delay only with GIF frames');
  }

  if (output !== undefined && !output.toLowerCase().endsWith(`.${ext}`)) {
    throw new Error(`Output must be a .${ext} file`);
  }

  const images = await references(task, args.images, args.recent);
  const sheet = frames ? await animation(frames, signal, delay) : undefined;
  signal.throwIfAborted();
  const edit = images.length > 0;
  task.progress(edit ? 'Editing image' : 'Generating image');

  const response = await client.post(
    `/codex/images/${edit ? 'edits' : 'generations'}`,
    {
      model: 'gpt-image-2',
      prompt: sheet ? `${sheet.prompt}\n\n${args.prompt}` : args.prompt,
      quality: args.quality ?? 'auto',
      size: sheet?.size ?? args.size ?? 'auto',
      background: args.transparent ? 'transparent' : 'opaque',
      ...(edit && {images}),
    },
    {'x-codex-image-turn-id': randomUUID()},
  );

  const result = await response.json();
  signal.throwIfAborted();
  const encoded = result?.data?.[0]?.b64_json;
  const png = Buffer.from(typeof encoded === 'string' ? encoded : '', 'base64');

  if (!isPng(png)) {
    throw new Error('OpenAI did not return a PNG image');
  }

  const data = sheet ? await sheet.encode(png) : png;

  const preview = sheet
    ? await convertToPng(data.toString('base64'), 'image/gif')
    : await resizeImage(data, 'image/png');

  if (!preview) {
    throw new Error('Could not decode the generated image');
  }

  signal.throwIfAborted();
  const path = await save(ctx, data, ext, output);

  return {
    content: [
      {type: 'text', text: path},
      {type: 'image', data: preview.data, mimeType: preview.mimeType},
    ],
    details: undefined,
  };
};

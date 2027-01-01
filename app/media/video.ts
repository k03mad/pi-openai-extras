import {provide, readLocal} from '../lib/files.ts';
import type {Block, McpResult, Task} from '../lib/types.ts';

import {analyze} from './analysis.ts';

interface Video {
  path: string;
  prompt?: string;
  start?: number;
  end?: number;
  fps?: number;
}

const checkWindow = (start: number, end: number, fps: number): void => {
  if (!Number.isFinite(end) || end <= start) {
    throw new Error('Video end must be after start');
  }

  if (end - start > 60 || (end - start) * fps > 60) {
    throw new Error(
      `Window ${start}–${end}s is too large. Set start/end and fps for at most 60 seconds and 60 frames.`,
    );
  }
};

const nextCursor = (page: McpResult): string | undefined => {
  const text = page.content.find(block => block.type === 'text')?.text;

  const cursor = text?.includes('next_cursor')
    ? JSON.parse(text).next_cursor
    : page.structuredContent?.['next_cursor'];

  if (cursor === undefined || cursor === null) {
    return undefined;
  }

  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 96) {
    throw new Error('Invalid video cursor');
  }

  return cursor;
};

const collect = async (
  task: Task,
  view: Record<string, unknown>,
  hasAudio: boolean,
): Promise<Block[]> => {
  const media: Block[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let size = 0;
  let frames = 0;

  do {
    task.signal.throwIfAborted();

    const page = await task.client.call('video_understanding.video_view', {
      ...view,
      ...(cursor && {cursor}),
    });

    for (const block of page.content) {
      if (block.type !== 'image' && block.type !== 'audio') {
        continue;
      }

      if (block.type === 'image') {
        frames++;
      }

      size += block.data?.length ?? 0;

      if (frames > 60 || size > 32 * 1024 * 1024) {
        throw new Error('Video sample is too large. Select a smaller window or lower fps.');
      }

      media.push(block);
    }

    cursor = nextCursor(page);

    if (cursor) {
      if (seen.has(cursor) || seen.size >= 60) {
        throw new Error('Invalid video pagination sequence');
      }

      seen.add(cursor);
    }
  } while (cursor);

  if (!frames || (hasAudio && frames === media.length)) {
    throw new Error('Video sample is missing requested frames or audio');
  }

  return media;
};

export const video = async (args: Video, task: Task, mime: string): Promise<string> => {
  const {start = 0, fps = 1} = args;

  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(fps) || fps <= 0 || fps > 60) {
    throw new Error('Video start must be nonnegative and fps must be in (0, 60]');
  }

  if (args.end !== undefined) {
    checkWindow(start, args.end, fps);
  }

  const data = await readLocal(task.ctx, args.path, 100 * 1024 * 1024);
  task.signal.throwIfAborted();
  task.progress('Uploading video');
  const tool = 'video_understanding.get_metadata';
  const path = await provide(task, args.path, mime, data, tool);
  task.signal.throwIfAborted();
  const {structuredContent: meta} = await task.client.call(tool, {path});
  const {duration_seconds: duration, has_audio: hasAudio, source_ref: source} = meta ?? {};
  const ref = source ?? `sediment://${path.file_id}`;

  if (
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    typeof hasAudio !== 'boolean' ||
    typeof ref !== 'string' ||
    !/^sediment:\/\/file_[\w-]+$/u.test(ref)
  ) {
    throw new Error('Invalid video metadata');
  }

  const end = args.end ?? duration;

  if (start >= duration || end > duration) {
    throw new Error(`Video window exceeds the duration of ${duration}s`);
  }

  checkWindow(start, end, fps);
  const summary = `Video ${start}–${end}s of ${duration}s, ${fps} fps, ${hasAudio ? 'with audio' : 'no audio track'}`;
  task.progress(summary);

  const view = {
    source_ref: ref,
    modalities: hasAudio ? ['frames', 'audio'] : ['frames'],
    fps,
    resolution: 360,
    start,
    end,
  };

  const media = await collect(task, view, hasAudio);
  const prompt = args.prompt ?? 'Describe the action and any sounds or speech.';

  const text = await analyze(
    task,
    `${summary}. Frames are in chronological order.\n${prompt}`,
    media,
  );

  return `${summary}\n\n${text}`;
};

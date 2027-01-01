import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import {readLocal} from '../lib/files.ts';
import type {Task} from '../lib/types.ts';

import {download} from './download.ts';

const limit = 20 * 1024 * 1024;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');

export const isPng = (data: Buffer): boolean => data.subarray(0, 8).equals(png);

const mime = (data: Buffer): string => {
  if (isPng(data)) {
    return 'image/png';
  }

  if (data.subarray(0, 3).equals(jpeg)) {
    return 'image/jpeg';
  }

  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }

  throw new Error('Expected a PNG, JPEG or WebP reference image');
};

const recentImages = (ctx: ExtensionContext, count: number): Buffer[] => {
  const images: Buffer[] = [];

  for (const entry of ctx.sessionManager.getBranch().toReversed()) {
    if (entry.type !== 'message') {
      continue;
    }

    const {message} = entry;

    if (
      (message.role !== 'user' && message.role !== 'toolResult') ||
      !Array.isArray(message.content)
    ) {
      continue;
    }

    for (const block of message.content.toReversed()) {
      if (block.type !== 'image') {
        continue;
      }

      if (Buffer.byteLength(block.data, 'base64') > limit) {
        throw new Error('Session image exceeds the file size limit');
      }

      images.unshift(Buffer.from(block.data, 'base64'));

      if (images.length === count) {
        return images;
      }
    }
  }

  throw new Error(`Expected ${count} recent images on this branch, found ${images.length}`);
};

export const references = async (
  {ctx, signal}: Task,
  images?: string[],
  recent?: number,
): Promise<{image_url: string}[]> => {
  if (images && recent) {
    throw new Error('Use either images or recent, not both');
  }

  const data = recent ? recentImages(ctx, recent) : [];

  for (const source of images ?? []) {
    signal.throwIfAborted();

    data.push(
      await (/^[a-z][\w+.-]*:\/\//iu.test(source)
        ? download(source, signal, limit)
        : readLocal(ctx, source, limit)),
    );
  }

  return data.map(bytes => ({image_url: `data:${mime(bytes)};base64,${bytes.toString('base64')}`}));
};

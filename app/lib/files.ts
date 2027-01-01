import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open, rm} from 'node:fs/promises';
import path from 'node:path';

import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import type {Task} from './types.ts';

export const readLocal = async (
  ctx: ExtensionContext,
  file: string,
  maxBytes: number,
): Promise<Buffer> => {
  const handle = await open(path.resolve(ctx.cwd, file), constants.O_RDONLY + constants.O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) {
      throw new Error(`Expected a non-empty file of at most ${maxBytes} bytes`);
    }

    const data = Buffer.alloc(stat.size);
    let offset = 0;

    while (offset < data.length) {
      const {bytesRead} = await handle.read(data, offset, data.length - offset);

      if (!bytesRead) {
        throw new Error('File changed while reading');
      }

      offset += bytesRead;
    }

    return data;
  } finally {
    await handle.close();
  }
};

export const save = async (
  ctx: ExtensionContext,
  data: Buffer,
  ext: string,
  output?: string,
): Promise<string> => {
  const file = path.resolve(ctx.cwd, output ?? `openai-${randomUUID()}.${ext}`);

  if (path.extname(file).toLowerCase() !== `.${ext}`) {
    throw new Error(`Output must be a .${ext} file`);
  }

  const handle = await open(file, 'wx', 0o600);

  try {
    await handle.writeFile(data);
  } catch (err) {
    await rm(file, {force: true});
    throw err;
  } finally {
    await handle.close();
  }

  return file;
};

const signedUrl = (value: string): URL => {
  const url = URL.parse(value);

  if (
    url?.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/\.(?:oaiusercontent\.com|blob\.core\.windows\.net|openai\.com)$/u.test(url.hostname)
  ) {
    throw new Error('Unexpected OpenAI file host');
  }

  return url;
};

export const download = async (
  url: string,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Buffer> => {
  const res = await fetch(signedUrl(url), {signal, redirect: 'error'});

  if (!res.ok || !res.body) {
    throw new Error(`Download failed (HTTP ${res.status})`);
  }

  const chunks: Uint8Array[] = [];
  let bytes = 0;

  for await (const chunk of res.body) {
    bytes += chunk.length;

    if (bytes > maxBytes) {
      throw new Error('Download exceeds the file size limit');
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
};

interface ProvidedFile {
  file_id: string;
  download_url: string;
  file_name: string;
  mime_type: string;
}

export const provide = async (
  {client, signal}: Task,
  file: string,
  mime: string,
  data: Buffer,
  tool: 'sound.extend_audio' | 'video_understanding.get_metadata',
): Promise<ProvidedFile> => {
  const name = path.basename(file);
  const [connector, action] = tool.split('.');

  const create = await client.post('/files', {
    file_name: name,
    file_size: data.length,
    use_case: 'codex',
    codex_connector_id:
      connector === 'sound' ? 'connector_openai_audiogen' : 'connector_openai_video_tool',
    codex_action_name: action,
    codex_model: 'gpt-6.3-astra',
  });

  const info = await create.json();

  if (!/^file_[\w-]+$/u.test(info.file_id)) {
    throw new Error('Invalid OpenAI file ID');
  }

  // never forward ChatGPT credentials to blob storage
  const uploaded = await fetch(signedUrl(info.upload_url), {
    method: 'PUT',
    headers: {'x-ms-blob-type': 'BlockBlob', ...info.upload_headers},
    body: new Uint8Array(data),
    redirect: 'error',
    signal,
  });

  if (!uploaded.ok) {
    throw new Error(`Upload failed (HTTP ${uploaded.status})`);
  }

  const complete = await client.post(`/files/${info.file_id}/uploaded`, {});
  const {download_url} = await complete.json();
  signedUrl(download_url);

  return {file_id: info.file_id, download_url, file_name: name, mime_type: mime};
};

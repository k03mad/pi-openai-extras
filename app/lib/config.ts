import {randomUUID} from 'node:crypto';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {getAgentDir} from '@earendil-works/pi-coding-agent';
import {lock} from 'proper-lockfile';

export const tools = ['image', 'sound', 'media'] as const;
export const levels = ['default', 'low', 'medium', 'high'] as const;
export type Tool = (typeof tools)[number];

export interface Settings {
  fast: boolean;
  verbosity: (typeof levels)[number];
  tools: Record<Tool, boolean>;
}

const key = 'openai-extras';
const file = (): string => path.join(getAgentDir(), 'ext-config.json');

export const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const invalid = (): never => {
  throw new Error('Invalid openai-extras settings in ext-config.json');
};

const parse = (input: unknown = {}): Settings => {
  if (!object(input)) {
    return invalid();
  }

  const {fast = false, verbosity = 'default', tools: flags = {}} = input;

  if (typeof fast !== 'boolean' || !object(flags)) {
    return invalid();
  }

  const level = levels.find(value => value === verbosity);
  const {image = true, sound = true, media = true} = flags;

  if (
    !level ||
    typeof image !== 'boolean' ||
    typeof sound !== 'boolean' ||
    typeof media !== 'boolean'
  ) {
    return invalid();
  }

  return {fast, verbosity: level, tools: {image, sound, media}};
};

const read = async (): Promise<Record<string, unknown>> => {
  let raw: string;

  try {
    raw = await readFile(file(), 'utf8');
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
      return {};
    }

    throw err;
  }

  const data: unknown = JSON.parse(raw);

  if (!object(data)) {
    return invalid();
  }

  return data;
};

export const load = async (): Promise<Settings> => {
  const data = await read();
  return parse(data[key]);
};

export const saveSettings = async (before: Settings, after: Settings): Promise<Settings> => {
  const target = file();
  let compromised: Error | undefined;

  const release = await lock(target, {
    realpath: false,
    retries: {retries: 5, minTimeout: 100, maxTimeout: 1000},
    onCompromised: error => {
      compromised = error;
    },
  });

  const temp = `${target}.${randomUUID()}.tmp`;

  try {
    // only apply fields edited in this menu; other Pi sessions share the file
    const data = await read();
    const next = parse(data[key]);

    if (before.fast !== after.fast) {
      next.fast = after.fast;
    }

    if (before.verbosity !== after.verbosity) {
      next.verbosity = after.verbosity;
    }

    for (const id of tools) {
      if (before.tools[id] !== after.tools[id]) {
        next.tools[id] = after.tools[id];
      }
    }

    const disabled = tools.filter(id => !next.tools[id]);

    const overrides = {
      ...(next.fast && {fast: true}),
      ...(next.verbosity !== 'default' && {verbosity: next.verbosity}),
      ...(disabled.length > 0 && {tools: Object.fromEntries(disabled.map(id => [id, false]))}),
    };

    if (Object.keys(overrides).length > 0) {
      data[key] = overrides;
    } else {
      delete data['openai-extras'];
    }

    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, {flag: 'wx', mode: 0o600});

    if (compromised) {
      throw compromised;
    }

    await rename(temp, target);
    return next;
  } finally {
    await rm(temp, {force: true}).finally(release);
  }
};

import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {TestContext} from 'node:test';

import {
  type AgentSession,
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  type ExtensionContext,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';

import extras from '../app/index.ts';

export const directory = async (t: TestContext): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pi-extras-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  t.mock.property(process, 'env', {PI_CODING_AGENT_DIR: dir, PI_OFFLINE: '1', HOME: dir});
  return dir;
};

export const registry = async (
  t: TestContext,
  provider = 'openai',
  codex = true,
): Promise<ExtensionContext & {runtime: ModelRuntime}> => {
  const cwd = await directory(t);
  const authPath = path.join(cwd, 'auth.json');
  const claims = {'https://api.openai.com/auth': {chatgpt_account_id: 'test-account'}};
  const access = `a.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.b`;
  const oauth = {type: 'oauth', access, refresh: 'test', expires: 4_102_444_800_000};

  const auth = {
    openai: oauth,
    ...(codex && {'openai-codex': oauth}),
    anthropic: {type: 'api_key', key: 'test'},
  };

  await writeFile(authPath, JSON.stringify(auth));
  const runtime = await ModelRuntime.create({authPath, modelsPath: null, allowModelNetwork: false});
  t.after(() => runtime.dispose());
  const modelRegistry = new ModelRegistry(runtime);
  const model = modelRegistry.getAvailable().find(item => item.provider === provider);
  assert.ok(model);
  return {runtime, modelRegistry, model, cwd} as ExtensionContext & {runtime: ModelRuntime};
};

export const start = async (
  t: TestContext,
  provider = 'openai',
  settings?: unknown,
  codex = true,
): Promise<AgentSession> => {
  const {cwd, runtime, model} = await registry(t, provider, codex);
  assert.ok(model);

  if (settings !== undefined) {
    await writeFile(path.join(cwd, 'ext-config.json'), JSON.stringify({'openai-extras': settings}));
  }

  const settingsManager = SettingsManager.inMemory();

  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    extensionFactories: [extras, createCodemodeExtension()],
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });

  await resourceLoader.reload();

  const {session, extensionsResult} = await createAgentSession({
    modelRuntime: runtime,
    cwd,
    agentDir: cwd,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    model,
  });

  t.after(() => session.dispose());
  assert.deepEqual(extensionsResult.errors, []);
  const errors: unknown[] = [];
  await session.bindExtensions({onError: err => errors.push(err)});
  t.after(() => assert.deepEqual(errors, []));
  return session;
};

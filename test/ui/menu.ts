import assert from 'node:assert/strict';
import {readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

import type {
  AgentSession,
  ExtensionUIContext,
  KeybindingsManager,
  Theme,
} from '@earendil-works/pi-coding-agent';
import {getKeybindings, type TUI, visibleWidth} from '@earendil-works/pi-tui';

import {start} from '../helpers.ts';

const down = '\u001B[B';
const up = '\u001B[A';
const right = '\u001B[C';
const left = '\u001B[D';
const enter = '\r';

const ui = async (
  t: TestContext,
  provider = 'openai',
  codex = true,
): Promise<{
  session: AgentSession;
  file: string;
  run: (keys: string[]) => Promise<void>;
  notices: string[];
  status: Map<string, string | undefined>;
  view: string[];
}> => {
  const session = await start(t, provider, undefined, codex);
  const runner = session.extensionRunner;
  const {cwd} = runner.createContext();
  const file = path.join(cwd, 'ext-config.json');
  const notices: string[] = [];
  const view: string[] = [];
  const status = new Map<string, string | undefined>();
  const theme = {bold: (s: string) => s, fg: (_color: string, s: string) => s} as Theme;
  const tui = {requestRender: () => true} as unknown as TUI;
  const kb = getKeybindings() as KeybindingsManager;
  let input: string[] = [];

  const context: ExtensionUIContext = {
    ...runner.getUIContext(),
    notify: text => notices.push(text),
    setStatus: (key, value) => status.set(key, value),
    custom: factory =>
      new Promise(resolve => {
        const component = factory(tui, theme, kb, resolve);
        assert.ok(!(component instanceof Promise));
        component.invalidate();
        view.push(...component.render(80));

        assert.equal(
          component.render(12).every(line => visibleWidth(line) <= 12),
          true,
        );

        for (const key of input) {
          component.handleInput?.(key);
        }
      }),
  };

  runner.setUIContext(context, 'tui');

  return {
    session,
    file,
    notices,
    status,
    view,
    run: async (keys: string[]): Promise<void> => {
      input = keys;
      await session.prompt('/openai');
    },
  };
};

test('saves edited settings and applies them to the footer and tool list', async t => {
  const {run, view, file, status, session} = await ui(t);

  await run([right, down, left, up, up, ' ', enter]);

  assert.match(view.join('\n'), /Fast mode +off/u);
  assert.match(view.join('\n'), /Verbosity +default/u);

  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    'openai-extras': {fast: true, verbosity: 'high', tools: {media: false}},
  });

  assert.equal(status.get('openai-fast'), 'fast');
  assert.equal(session.getCallableToolNames().includes('openai_media'), false);
});

test('does not write or apply canceled changes', async t => {
  const {run, file, session} = await ui(t);

  await run([' ', down, right, '\u001B']);

  await assert.rejects(stat(file), {code: 'ENOENT'});
  assert.deepEqual(await session.extensionRunner.emitBeforeProviderRequest({}), {});
});

test('explains unavailable tools and does not create config for unchanged defaults', async t => {
  const {run, view, file} = await ui(t, 'openai', false);

  await run([enter]);

  assert.match(view.join('\n'), /openai-codex sign-in/u);
  await assert.rejects(stat(file), {code: 'ENOENT'});
});

test('rejects the command in non-OpenAI chats', async t => {
  const {run, notices, view} = await ui(t, 'anthropic');

  await run([]);

  assert.deepEqual(view, []);
  assert.match(notices.join(''), /ChatGPT/u);
});

test('reports invalid settings without overwriting the file', async t => {
  const {run, notices, file} = await ui(t);
  await writeFile(file, '{');

  await run([enter]);

  assert.match(notices.join(''), /ext-config.json/u);
  assert.equal(await readFile(file, 'utf8'), '{');
});

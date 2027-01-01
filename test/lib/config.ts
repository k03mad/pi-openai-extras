import assert from 'node:assert/strict';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';

import {load, saveSettings} from '../../app/lib/config.ts';
import {directory} from '../helpers.ts';

test('loads the defaults without creating a config file', async t => {
  const dir = await directory(t);

  const settings = await load();

  assert.deepEqual(settings, {
    fast: false,
    verbosity: 'default',
    tools: {image: true, sound: true, media: true},
  });

  assert.deepEqual(await readdir(dir), []);
});

for (const value of [
  null,
  1,
  [],
  {fast: 0},
  {verbosity: 'auto'},
  {tools: null},
  {tools: {image: 'yes'}},
  {tools: {sound: 0}},
  {tools: {media: 1}},
]) {
  test(`rejects invalid settings ${JSON.stringify(value)}`, async t => {
    const dir = await directory(t);
    await writeFile(path.join(dir, 'ext-config.json'), JSON.stringify({'openai-extras': value}));

    await assert.rejects(load(), /Invalid openai-extras/u);
  });
}

test('surfaces filesystem errors other than a missing file', async t => {
  const dir = await directory(t);
  await mkdir(path.join(dir, 'ext-config.json'));

  await assert.rejects(load(), {code: 'EISDIR'});
});

test('stores only changes from defaults and keeps concurrent settings', async t => {
  const dir = await directory(t);
  const initial = await load();
  const file = path.join(dir, 'ext-config.json');
  await writeFile(file, JSON.stringify({'other': 7, 'openai-extras': {tools: {sound: false}}}));

  await saveSettings(initial, {
    fast: true,
    verbosity: 'low',
    tools: {...initial.tools, image: false},
  });

  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    'other': 7,
    'openai-extras': {fast: true, verbosity: 'low', tools: {image: false, sound: false}},
  });

  assert.deepEqual(await readdir(dir), ['ext-config.json']);
});

test('removes the settings section after returning to defaults', async t => {
  const dir = await directory(t);
  const initial = await load();
  const updated = await saveSettings(initial, {...initial, fast: true});

  await saveSettings(updated, initial);

  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'ext-config.json'), 'utf8')), {});
});

for (const raw of ['[]', '{']) {
  test(`does not overwrite damaged shared config ${raw}`, async t => {
    const dir = await directory(t);
    const file = path.join(dir, 'ext-config.json');
    const initial = await load();
    await writeFile(file, raw);

    await assert.rejects(saveSettings(initial, {...initial, fast: true}));

    assert.equal(await readFile(file, 'utf8'), raw);
    assert.deepEqual(await readdir(dir), ['ext-config.json']);
  });
}

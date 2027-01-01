import {writeFile} from 'node:fs/promises';
import path from 'node:path';

const setup = async ({agent}: {agent: string}): Promise<void> => {
  const auth = {
    'openai-codex': {type: 'oauth', access: 'demo', refresh: 'demo', expires: 4_102_444_800_000},
  };

  await writeFile(path.join(agent, 'auth.json'), JSON.stringify(auth));
};

export default [
  {
    rows: 16,
    marker: 'Media analysis',
    model: 'openai-codex/gpt-6.3-astra',
    status: ['gpt-6.3-astra', 'medium'],
    steps: [['/openai', '\r']],
    setup,
  },
];

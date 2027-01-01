import type {ExtensionContext} from '@earendil-works/pi-coding-agent';
import {truncateToWidth} from '@earendil-works/pi-tui';

import {levels, tools, type Settings} from '../lib/config.ts';

const display = (value: boolean): string => (value ? 'on' : 'off');

const rows = ['fast', 'verbosity', ...tools] as const;

const labels = {
  fast: 'Fast mode',
  verbosity: 'Verbosity',
  image: 'Image generation',
  sound: 'Sound generation',
  media: 'Media analysis',
};

export const menu = (
  ctx: ExtensionContext,
  current: Settings,
  available: boolean,
): Promise<Settings | null> =>
  ctx.ui.custom<Settings | null>((tui, theme, keys, done) => {
    const draft = structuredClone(current);
    let index = 0;

    return {
      invalidate: (): void => {
        // rendered from current state
      },
      render(width): string[] {
        const lines = [theme.fg('accent', theme.bold(' OpenAI')), '', theme.fg('muted', ' Model')];

        for (const [i, id] of rows.entries()) {
          if (id === 'image') {
            lines.push('', theme.fg('muted', ' Tools'));
          }

          const setting = id === 'fast' || id === 'verbosity' ? draft[id] : draft.tools[id];
          const value = typeof setting === 'string' ? setting : display(setting);
          const line = `${i === index ? ' → ' : '   '}${labels[id].padEnd(22)}${value}`;
          lines.push(i === index ? theme.fg('accent', line) : line);
        }

        if (!available) {
          lines.push('', theme.fg('warning', ' Tools require openai-codex sign-in.'));
        }

        lines.push('', theme.fg('dim', ' ↑↓ select · ←→ change · enter save · esc cancel'), '');
        return lines.map(line => truncateToWidth(line, width));
      },
      handleInput(data): void {
        if (keys.matches(data, 'tui.select.cancel')) {
          return done(null);
        }

        if (keys.matches(data, 'tui.select.confirm')) {
          return done(draft);
        }

        const left = keys.matches(data, 'tui.editor.cursorLeft');

        if (keys.matches(data, 'tui.select.up')) {
          index = (index + rows.length - 1) % rows.length;
        } else if (keys.matches(data, 'tui.select.down')) {
          index = (index + 1) % rows.length;
        } else if (left || data === ' ' || keys.matches(data, 'tui.editor.cursorRight')) {
          const id = rows[index] as (typeof rows)[number];

          if (id === 'fast') {
            draft.fast = !draft.fast;
          } else if (id === 'verbosity') {
            const next = levels.indexOf(draft.verbosity) + (left ? -1 : 1);

            draft.verbosity = levels[
              (next + levels.length) % levels.length
            ] as Settings['verbosity'];
          } else {
            draft.tools[id] = !draft.tools[id];
          }
        }

        tui.requestRender();
      },
    };
  });

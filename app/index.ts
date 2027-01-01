import {isDeepStrictEqual} from 'node:util';

import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type {Static, TSchema} from 'typebox';

import * as image from './image/tool.ts';
import {connect, subscribed, subscription} from './lib/client.ts';
import {load, object, saveSettings, tools, type Settings, type Tool} from './lib/config.ts';
import type {Task} from './lib/types.ts';
import * as media from './media/tool.ts';
import * as sound from './sound/tool.ts';
import {menu} from './ui/menu.ts';

interface Feature<T extends TSchema> {
  description: string;
  parameters: T;
  execute: (args: Static<T>, task: Task) => Promise<AgentToolResult<undefined>>;
}

const define = <T extends TSchema>(
  id: Tool,
  label: string,
  feature: Feature<T>,
  disabled: AbortSignal,
): ToolDefinition<T, undefined> => ({
  name: `openai_${id}`,
  label,
  description: feature.description,
  parameters: feature.parameters,
  exposure: disabled.aborted ? 'hidden' : 'direct',
  async execute(_callId, args, signal, update, ctx): Promise<AgentToolResult<undefined>> {
    const signals = [disabled, AbortSignal.timeout(15 * 60_000)];

    if (signal) {
      signals.push(signal);
    }

    const combined = AbortSignal.any(signals);
    const client = await connect(ctx, combined);

    return feature.execute(args, {
      ctx,
      client,
      signal: combined,
      progress: text => update?.({content: [{type: 'text', text}], details: undefined}),
    });
  },
});

export default function extras(pi: ExtensionAPI): void {
  let settings: Settings | undefined;
  const active = new Map<Tool, AbortController>();

  const sync = (ctx: ExtensionContext): void => {
    const eligible = settings && subscription(ctx);

    if (ctx.hasUI) {
      ctx.ui.setStatus('openai-fast', settings?.fast && subscribed(ctx) ? 'fast' : undefined);
    }

    for (const id of tools) {
      const enabled = Boolean(eligible && settings?.tools[id]);

      if (enabled === active.has(id)) {
        continue;
      }

      const controller = active.get(id) ?? new AbortController();

      if (enabled) {
        active.set(id, controller);
      } else {
        controller.abort();
        active.delete(id);
      }

      // re-register as hidden so neither a saved loadout nor Code Mode can reactivate it
      switch (id) {
        case 'image': {
          pi.registerTool(define(id, 'OpenAI Image', image, controller.signal));
          break;
        }

        case 'sound': {
          pi.registerTool(define(id, 'OpenAI Sound', sound, controller.signal));
          break;
        }

        default: {
          pi.registerTool(define(id, 'OpenAI Media', media, controller.signal));
          break;
        }
      }
    }
  };

  pi.on('session_start', async (_event, ctx) => {
    try {
      settings = await load();
    } catch {
      settings = undefined;

      ctx.ui.notify(
        'Cannot read openai-extras in ext-config.json. OpenAI extras disabled.',
        'error',
      );
    }

    sync(ctx);
  });

  pi.on('model_select', (_event, ctx) => sync(ctx));
  pi.on('before_agent_start', (_event, ctx) => sync(ctx));

  pi.on('session_shutdown', () => {
    for (const controller of active.values()) {
      controller.abort();
    }

    active.clear();
  });

  pi.on('before_provider_request', ({payload}, ctx) => {
    if (!settings || !subscribed(ctx) || !object(payload)) {
      return;
    }

    const {fast, verbosity} = settings;

    if (!fast && verbosity === 'default') {
      return;
    }

    const text = object(payload['text']) ? payload['text'] : {};

    return {
      ...payload,
      ...(fast && {service_tier: 'priority'}),
      ...(verbosity !== 'default' && {text: {...text, verbosity}}),
    };
  });

  pi.registerCommand('openai', {
    description: 'Configure OpenAI model settings and media tools',
    handler: async (_args, ctx) => {
      if (!subscribed(ctx) || ctx.mode !== 'tui') {
        ctx.ui.notify('/openai requires a ChatGPT subscription model in the TUI.', 'warning');
        return;
      }

      try {
        const before = await load();
        const after = await menu(ctx, before, Boolean(subscription(ctx)));

        if (!after) {
          return;
        }

        settings = isDeepStrictEqual(before, after) ? before : await saveSettings(before, after);
      } catch {
        ctx.ui.notify(
          'Cannot update OpenAI settings. Check ext-config.json and its permissions.',
          'error',
        );

        return;
      }

      sync(ctx);
    },
  });
}

import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import {apps} from './apps.ts';
import type {Client} from './types.ts';

const backend = 'https://chatgpt.com/backend-api';

export const subscribed = ({model, modelRegistry}: ExtensionContext): boolean =>
  model !== undefined &&
  (model.provider === 'openai' || model.provider === 'openai-codex') &&
  modelRegistry.isUsingOAuth(model);

export const subscription = (ctx: ExtensionContext): ExtensionContext['model'] => {
  if (!subscribed(ctx)) {
    return undefined;
  }

  return ctx.modelRegistry
    .getAvailable()
    .find(
      m =>
        m.provider === 'openai-codex' &&
        m.api === 'openai-codex-responses' &&
        m.baseUrl === backend &&
        ctx.modelRegistry.isUsingOAuth(m),
    );
};

export const connect = async (ctx: ExtensionContext, signal: AbortSignal): Promise<Client> => {
  signal.throwIfAborted();
  const model = subscription(ctx);

  if (!model) {
    throw new Error('Requires an OpenAI chat and openai-codex sign-in');
  }

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  signal.throwIfAborted();

  if (
    !auth.ok ||
    !auth.apiKey ||
    auth.apiKey.startsWith('sk-') ||
    (auth.baseUrl && auth.baseUrl !== backend) ||
    !ctx.modelRegistry.isUsingOAuth(model)
  ) {
    throw new Error('ChatGPT sign-in unavailable');
  }

  const headers = new Headers();

  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value !== null) {
      headers.set(name, value);
    }
  }

  headers.set('Authorization', `Bearer ${auth.apiKey}`);
  headers.set('originator', 'pi');
  const payload = auth.apiKey.split('.')[1];

  if (payload) {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const account = claims['https://api.openai.com/auth']?.chatgpt_account_id;

    if (account) {
      headers.set('chatgpt-account-id', account);
    }
  }

  const post: Client['post'] = async (path, body, extra) => {
    signal.throwIfAborted();

    if (!subscribed(ctx) || !ctx.modelRegistry.isUsingOAuth(model)) {
      throw new Error('OpenAI sign-in changed');
    }

    const request = new Headers(headers);

    for (const [k, v] of Object.entries(extra ?? {})) {
      request.set(k, v);
    }

    if (!(body instanceof FormData)) {
      request.set('Content-Type', 'application/json');
    }

    const response = await fetch(backend + path, {
      method: 'POST',
      headers: request,
      body: body instanceof FormData ? body : JSON.stringify(body),
      signal,
      redirect: 'error',
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`OpenAI ${path.split('/')[1]} request failed (HTTP ${response.status})`);
    }

    return response;
  };

  return {post, call: apps(post)};
};

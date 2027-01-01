import {VERSION} from '@earendil-works/pi-coding-agent';

import type {Client, McpResult} from './types.ts';

const endpoint = '/ps/mcp';

export const apps = (post: Client['post']): Client['call'] => {
  const headers: Record<string, string> = {
    'X-OpenAI-Product-Sku': 'codex',
    'Accept': 'application/json, text/event-stream',
  };

  let id = 0;

  const rpc = async (method: string, params: unknown): Promise<unknown> => {
    const requestId = ++id;
    const res = await post(endpoint, {jsonrpc: '2.0', id: requestId, method, params}, headers);
    const session = res.headers.get('mcp-session-id');

    if (session) {
      headers['mcp-session-id'] = session;
    }

    const data = await res.text();
    const raw = data.trim();

    const message = raw.startsWith('{')
      ? JSON.parse(raw)
      : raw
          .split(/\r?\n/u)
          .filter(line => line.startsWith('data:') && line.slice(5).trim() !== '[DONE]')
          .map(line => JSON.parse(line.slice(5)))
          .find(item => item.id === requestId);

    if (message?.id !== requestId || message.error || !message.result) {
      throw new Error(`ChatGPT Apps: ${method} failed`);
    }

    return message.result;
  };

  return async (name, args) => {
    if (!id) {
      const protocolVersion = '2025-06-18';

      const result = (await rpc('initialize', {
        protocolVersion,
        capabilities: {},
        clientInfo: {name: 'pi', version: VERSION},
      })) as {protocolVersion: string};

      headers['mcp-protocol-version'] = result.protocolVersion;

      await post(
        endpoint,
        {jsonrpc: '2.0', method: 'notifications/initialized', params: {}},
        headers,
      );
    }

    const result = (await rpc('tools/call', {name, arguments: args})) as McpResult & {
      isError?: boolean;
    };

    if (result.isError || !Array.isArray(result.content)) {
      throw new TypeError(`ChatGPT Apps: ${name} failed`);
    }

    return result;
  };
};

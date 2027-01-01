import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

export interface Block {
  type: string;
  text?: string;
  mimeType?: string;
  data?: string;
  name?: string;
  _meta?: Record<string, unknown>;
}

export interface McpResult {
  content: Block[];
  structuredContent?: Record<string, unknown>;
}

export interface Client {
  post: (path: string, body: unknown, headers?: Record<string, string>) => Promise<Response>;
  call: (name: string, args: Record<string, unknown>) => Promise<McpResult>;
}

export interface Task {
  ctx: ExtensionContext;
  client: Client;
  signal: AbortSignal;
  progress: (text: string) => void;
}

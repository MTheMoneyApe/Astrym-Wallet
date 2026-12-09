import type { Server } from 'node:http';

export interface MockRpcResponse {
  error?: { message?: string };
  result?: unknown;
}

export interface MockRpcLogEntry {
  method: string;
  outcome: string;
}

export function clearMockRpcLog(): void;
export function closeServer(server: Server): Promise<void>;
export function getMockRpcLog(): MockRpcLogEntry[];
export function handleJsonRpcRequest(body: object): MockRpcResponse;
export function handleRo1JsonRpcRequest(body: object): MockRpcResponse;
export function createMockRpcHttpHandler(options?: { mode?: string }): (
  req: unknown,
  res: unknown,
) => void;

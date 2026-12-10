/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Process-level chat task queue.
 *
 * Although located in channel/, this module is intentionally shared
 * across channel, messaging, tools, and card layers as a process-level
 * singleton. Consumers: monitor.ts, dispatch.ts, oauth.ts, auto-auth.ts.
 *
 * Serializes admission for each account+chat while letting Core own adopted turns.
 * Used by both websocket inbound messages and synthetic message paths.
 */

type QueueStatus = 'queued' | 'immediate';

export interface ActiveDispatcherEntry {
  abortCard: () => Promise<void>;
  abortController?: AbortController;
}

const chatQueues = new Map<string, Promise<void>>();
const activeDispatchers = new Map<string, ActiveDispatcherEntry>();

/**
 * Append `:thread:{threadId}` suffix when threadId is present.
 * Consistent with the SDK's `:thread:` separator convention.
 */
export function threadScopedKey(base: string, threadId?: string): string {
  return threadId ? `${base}:thread:${threadId}` : base;
}

export function buildQueueKey(accountId: string, chatId: string, threadId?: string): string {
  return threadScopedKey(`${accountId}:${chatId}`, threadId);
}

export function registerActiveDispatcher(key: string, entry: ActiveDispatcherEntry, onlyIfVacant = false): boolean {
  if (onlyIfVacant && activeDispatchers.has(key)) return false;
  activeDispatchers.set(key, entry);
  return true;
}

export function unregisterActiveDispatcher(key: string, entry: ActiveDispatcherEntry): void {
  if (activeDispatchers.get(key) === entry) activeDispatchers.delete(key);
}

export function getActiveDispatcher(key: string): ActiveDispatcherEntry | undefined {
  return activeDispatchers.get(key);
}

export function enqueueFeishuChatTask(params: {
  accountId: string;
  chatId: string;
  threadId?: string;
  task: (releaseAdmission: () => void) => Promise<void>;
}): { status: QueueStatus; promise: Promise<void> } {
  const { accountId, chatId, threadId, task } = params;
  const key = buildQueueKey(accountId, chatId, threadId);
  const prev = chatQueues.get(key) ?? Promise.resolve();
  const status: QueueStatus = chatQueues.has(key) ? 'queued' : 'immediate';

  let releaseAdmission!: () => void;
  const admitted = new Promise<void>((resolve) => {
    releaseAdmission = resolve;
  });
  const run = () => task(releaseAdmission);
  const taskPromise = prev.then(run, run);
  const lane = Promise.race([taskPromise, admitted]);
  chatQueues.set(key, lane);

  const cleanup = (): void => {
    if (chatQueues.get(key) === lane) {
      chatQueues.delete(key);
    }
  };

  lane.then(cleanup, cleanup);

  return { status, promise: taskPromise };
}

/** @internal Test-only: reset all queue and dispatcher state. */
export function _resetChatQueueState(): void {
  chatQueues.clear();
  activeDispatchers.clear();
}

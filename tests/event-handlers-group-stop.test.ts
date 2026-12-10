import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetChatQueueState, buildQueueKey, registerActiveDispatcher } from '../src/channel/chat-queue';
import { handleMessageEvent } from '../src/channel/event-handlers';
import type { MonitorContext } from '../src/channel/types';
import { getLarkAccount } from '../src/core/accounts';
import { setLarkRuntime } from '../src/core/runtime-store';
import { handleFeishuMessage } from '../src/messaging/inbound/handler';

vi.mock('../src/messaging/inbound/handler', () => ({ handleFeishuMessage: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/messaging/inbound/topic-thread', () => ({ resolveNativeTopicThreadId: async () => 'omt_fixture' }));

beforeEach(() => {
  vi.clearAllMocks();
  _resetChatQueueState();
  setLarkRuntime({
    channel: {
      groups: {
        resolveGroupPolicy: () => ({ allowed: true }),
        resolveRequireMention: () => true,
      },
    },
  } as unknown as Parameters<typeof setLarkRuntime>[0]);
});

describe('stop in a group topic', () => {
  it.each([
    ['ou_allowed', true],
    ['ou_other', false],
  ])('checks group sender admission for %s before stopping the active turn', async (senderId, allowed) => {
    const cfg: OpenClawConfig = {
      channels: {
        feishu: {
          appId: 'fixture-app',
          appSecret: 'fixture-secret',
          threadSession: true,
          groupPolicy: 'allowlist',
          groups: { oc_fixture: { allowFrom: ['ou_allowed'] } },
        },
      },
    };
    const context = {
      cfg,
      accountId: 'default',
      lark: { account: getLarkAccount(cfg, 'default'), botOpenId: 'ou_bot' },
      chatHistories: new Map(),
      messageDedup: { tryRecord: () => true },
      log: vi.fn(),
      error: vi.fn(),
    } as unknown as MonitorContext;
    const dispatcher = { abortCard: vi.fn().mockResolvedValue(undefined), abortController: new AbortController() };
    registerActiveDispatcher(buildQueueKey('default', 'oc_fixture', 'omt_fixture'), dispatcher);

    await handleMessageEvent(context, {
      sender: { sender_id: { open_id: senderId }, sender_type: 'user' },
      message: {
        message_id: 'om_fixture',
        chat_id: 'oc_fixture',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '/stop' }),
        create_time: String(Date.now()),
      },
    });

    await vi.waitFor(() => expect(handleFeishuMessage).toHaveBeenCalledOnce());
    expect(dispatcher.abortController.signal.aborted).toBe(allowed);
    expect(dispatcher.abortCard).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });
});

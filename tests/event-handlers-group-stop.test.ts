import { resolveChannelGroupPolicy, resolveChannelGroupRequireMention } from 'openclaw/plugin-sdk/channel-policy';
import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetChatQueueState, buildQueueKey, registerActiveDispatcher } from '../src/channel/chat-queue';
import { handleMessageEvent } from '../src/channel/event-handlers';
import type { MonitorContext } from '../src/channel/types';
import { getLarkAccount } from '../src/core/accounts';
import { setLarkRuntime } from '../src/core/runtime-store';
import { handleFeishuMessage } from '../src/messaging/inbound/handler';
import { resolveNativeTopicThreadId } from '../src/messaging/inbound/topic-thread';

vi.mock('../src/messaging/inbound/handler', () => ({ handleFeishuMessage: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/messaging/inbound/topic-thread', () => ({ resolveNativeTopicThreadId: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  _resetChatQueueState();
  vi.mocked(resolveNativeTopicThreadId).mockImplementation(async ({ threadId }) => threadId ?? 'omt_fixture');
  setLarkRuntime({
    channel: {
      groups: {
        resolveGroupPolicy: resolveChannelGroupPolicy,
        resolveRequireMention: resolveChannelGroupRequireMention,
      },
    },
  } as unknown as Parameters<typeof setLarkRuntime>[0]);
});

function createTopicFixture(
  policy: Record<string, unknown> = {
    groupPolicy: 'allowlist',
    groups: { oc_fixture: { allowFrom: ['ou_allowed'] } },
  },
) {
  const cfg: OpenClawConfig = {
    channels: {
      feishu: {
        appId: 'fixture-app',
        appSecret: 'fixture-secret',
        threadSession: true,
        ...policy,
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
  return { context, dispatcher };
}

function event(senderId: string, text: string, threadId?: string) {
  return {
    sender: { sender_id: { open_id: senderId }, sender_type: 'user' },
    message: {
      message_id: `om_${threadId ?? 'unresolved'}`,
      chat_id: 'oc_fixture',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text }),
      thread_id: threadId,
      create_time: String(Date.now()),
    },
  };
}

describe('stop in a group topic', () => {
  it.each([
    ['ou_allowed', true],
    ['ou_other', false],
  ])('checks group sender admission for %s before stopping the active turn', async (senderId, allowed) => {
    const { context, dispatcher } = createTopicFixture();
    await handleMessageEvent(context, event(senderId, '/stop'));

    await vi.waitFor(() => expect(handleFeishuMessage).toHaveBeenCalledOnce());
    expect(dispatcher.abortController.signal.aborted).toBe(allowed);
    expect(dispatcher.abortCard).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it('keeps a disabled topic running even when the chat ID is on a legacy list', async () => {
    const { context, dispatcher } = createTopicFixture({ groupPolicy: 'disabled', groupAllowFrom: ['oc_fixture'] });
    await handleMessageEvent(context, event('ou_allowed', '/stop', 'omt_fixture'));

    await vi.waitFor(() => expect(handleFeishuMessage).toHaveBeenCalledOnce());
    expect(dispatcher.abortController.signal.aborted).toBe(false);
    expect(dispatcher.abortCard).not.toHaveBeenCalled();
  });

  it('stops a known topic while an earlier event is still resolving', async () => {
    const { context, dispatcher } = createTopicFixture();
    let finishLookup!: (threadId: string) => void;
    const lookup = new Promise<string>((resolve) => { finishLookup = resolve; });
    vi.mocked(resolveNativeTopicThreadId).mockReturnValueOnce(lookup);

    await handleMessageEvent(context, event('ou_allowed', 'Earlier message'));
    try {
      await handleMessageEvent(context, event('ou_allowed', '/stop', 'omt_fixture'));
      await vi.waitFor(() => expect(dispatcher.abortCard).toHaveBeenCalledOnce());
      expect(handleFeishuMessage).not.toHaveBeenCalled();
    } finally {
      finishLookup('omt_fixture');
      await vi.waitFor(() => expect(handleFeishuMessage).toHaveBeenCalledTimes(2));
    }
    expect(dispatcher.abortCard).toHaveBeenCalledOnce();
  });
});

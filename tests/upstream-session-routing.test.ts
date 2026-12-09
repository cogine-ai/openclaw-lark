import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import {
  _resetChatQueueState,
  enqueueFeishuChatTask,
  getActiveDispatcher,
  registerActiveDispatcher,
  unregisterActiveDispatcher,
} from '../src/channel/chat-queue';
import { getChatInfo } from '../src/core/chat-info-cache';
import { encodeFeishuRouteTarget } from '../src/core/targets';
import { getMessageFeishu } from '../src/messaging/shared/message-lookup';
import { listChatMembersFeishu } from '../src/messaging/outbound/chat-manage';
import { resolveFeishuOutboundSessionRoute } from '../src/messaging/outbound/session-route';
import { resolveNativeTopicThreadId } from '../src/messaging/inbound/topic-thread';
import { getToolUseTraceSteps, recordToolUseStart, startToolUseTraceRun } from '../src/card/tool-use-trace-store';

vi.mock('../src/core/chat-info-cache', () => ({ getChatInfo: vi.fn() }));
vi.mock('../src/messaging/shared/message-lookup', () => ({ getMessageFeishu: vi.fn() }));
vi.mock('../src/messaging/outbound/chat-manage', () => ({ listChatMembersFeishu: vi.fn() }));

const cfg: OpenClawConfig = { session: { dmScope: 'per-channel-peer' } };

beforeEach(() => {
  vi.resetAllMocks();
  _resetChatQueueState();
});

describe('Feishu outbound direct session route', () => {
  it('uses the inbound sender session and retains the conversation delivery address', async () => {
    vi.mocked(getChatInfo).mockResolvedValue({ chatMode: 'p2p' });
    vi.mocked(listChatMembersFeishu).mockResolvedValue({
      members: [{ memberId: 'ou_member', name: 'Member', memberIdType: 'open_id' }],
      hasMore: false,
    });
    const route = await resolveFeishuOutboundSessionRoute({ cfg, agentId: 'main', target: 'chat:oc_direct' });
    expect(route).toMatchObject({
      sessionKey: 'agent:main:feishu:direct:ou_member',
      to: 'chat:oc_direct',
      chatType: 'direct',
    });
  });

  it('keeps ordinary group sessions and their reply delivery metadata', async () => {
    vi.mocked(getChatInfo).mockResolvedValue({ chatMode: 'group' });
    const target = encodeFeishuRouteTarget({ target: 'chat:oc_group', replyToMessageId: 'om_reply', threadId: 'omt_thread' });
    await expect(resolveFeishuOutboundSessionRoute({ cfg, agentId: 'main', target })).resolves.toMatchObject({
      sessionKey: 'agent:main:feishu:group:oc_group',
      chatType: 'group',
      to: target,
      recipientSessionExact: false,
    });
    expect(listChatMembersFeishu).not.toHaveBeenCalled();
  });

  it('keeps direct user-addressed sessions without looking up chat membership', async () => {
    await expect(resolveFeishuOutboundSessionRoute({ cfg, agentId: 'main', target: 'user:ou_member' })).resolves.toMatchObject({
      sessionKey: 'agent:main:feishu:direct:ou_member',
      chatType: 'direct',
      to: 'user:ou_member',
    });
    expect(getChatInfo).not.toHaveBeenCalled();
  });

  it('only resolves an unambiguous counterpart and rechecks admission after discovery', async () => {
    vi.mocked(getChatInfo).mockResolvedValue({ chatMode: 'p2p' });
    vi.mocked(listChatMembersFeishu).mockResolvedValue({ members: [], hasMore: true });
    const target = { cfg, agentId: 'main', target: 'oc_direct' };
    await expect(resolveFeishuOutboundSessionRoute(target)).resolves.toMatchObject({
      to: 'chat:oc_direct',
      peer: { kind: 'direct', id: 'oc_direct' },
      recipientSessionExact: false,
    });

    vi.mocked(listChatMembersFeishu).mockClear();
    const assertDirectAdapterHandoff = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => {
      throw new Error('fixture turn closed');
    });
    await expect(resolveFeishuOutboundSessionRoute({ ...target, assertDirectAdapterHandoff })).rejects.toThrow(
      'fixture turn closed',
    );
    expect(listChatMembersFeishu).not.toHaveBeenCalled();
  });
});

describe('native topic routing', () => {
  it('uses the real topic thread for quote replies and keeps an existing thread ID', async () => {
    vi.mocked(getChatInfo).mockResolvedValue({ chatMode: 'topic' });
    vi.mocked(getMessageFeishu).mockResolvedValue({
      chatId: 'oc_topic',
      messageId: 'om_quote',
      threadId: 'omt_topic',
      content: '',
      contentType: 'text',
    });
    const event = { cfg, accountId: 'default', chatType: 'group', chatId: 'oc_topic', messageId: 'om_quote', threadSession: true };
    await expect(resolveNativeTopicThreadId(event)).resolves.toBe('omt_topic');
    await expect(resolveNativeTopicThreadId({ ...event, threadId: 'omt_existing' })).resolves.toBe('omt_existing');
    expect(getMessageFeishu).toHaveBeenCalledTimes(1);
  });
});

describe('Feishu ingress admission', () => {
  it('admits a follow-up in order while the adopted turn is still rendering', async () => {
    let admit!: () => void;
    const ready = new Promise<void>((resolve) => { admit = resolve; });
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const secondStarted = vi.fn();
    const route = { accountId: 'default', chatId: 'oc_fixture' };
    const first = enqueueFeishuChatTask({
      ...route,
      task: async (releaseAdmission) => {
        await ready;
        releaseAdmission();
        await finished;
      },
    });
    const second = enqueueFeishuChatTask({ ...route, task: async () => { secondStarted(); } });
    await Promise.resolve();
    expect(secondStarted).not.toHaveBeenCalled();

    const onFirstFinished = vi.fn();
    void first.promise.then(onFirstFinished);
    admit();
    await second.promise;
    expect(secondStarted).toHaveBeenCalledOnce();
    expect(onFirstFinished).not.toHaveBeenCalled();
    finish();
    await first.promise;
    expect(onFirstFinished).toHaveBeenCalledOnce();
  });

  it('does not let cleanup from the previous run remove the adopted dispatcher', () => {
    const previous = { abortCard: vi.fn() };
    const current = { abortCard: vi.fn() };
    registerActiveDispatcher('lane', previous);
    expect(registerActiveDispatcher('lane', current, true)).toBe(false);
    registerActiveDispatcher('lane', current);
    unregisterActiveDispatcher('lane', previous);
    expect(getActiveDispatcher('lane')).toBe(current);
  });

  it('keeps each card’s tool steps with its own trace after a follow-up is adopted', () => {
    const previous = startToolUseTraceRun('fixture-session')!;
    recordToolUseStart({ sessionKey: 'fixture-session', runId: 'previous', toolName: 'read' });
    const current = startToolUseTraceRun('fixture-session')!;
    recordToolUseStart({ sessionKey: 'fixture-session', runId: 'current', toolName: 'search' });

    expect(previous.getSteps().map((step) => step.toolName)).toEqual(['read']);
    previous.clear();
    expect(getToolUseTraceSteps('fixture-session').map((step) => step.toolName)).toEqual(['search']);
    current.clear();
  });
});

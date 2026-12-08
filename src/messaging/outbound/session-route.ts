import {
  type ChannelOutboundSessionRouteParams,
  buildChannelOutboundSessionRoute,
  stripChannelTargetPrefix,
} from 'openclaw/plugin-sdk/channel-core';
// @ts-expect-error OpenClaw 10.6 ships this SDK runtime entry without declarations.
import { captureChannelReadAuthority } from 'openclaw/plugin-sdk/fetch-runtime';
import { getLarkAccount } from '../../core/accounts';
import { getChatInfo } from '../../core/chat-info-cache';
import { normalizeFeishuTarget } from '../../core/targets';
import { listChatMembersFeishu } from './chat-manage';

/** Resolve Feishu DM session identity without changing its delivery address. */
export async function resolveFeishuOutboundSessionRoute(
  params: ChannelOutboundSessionRouteParams & { assertDirectAdapterHandoff?: () => void },
): Promise<ReturnType<typeof buildChannelOutboundSessionRoute> | null> {
  const rawTarget = stripChannelTargetPrefix(params.target, 'feishu', 'lark');
  const chatId = normalizeFeishuTarget(rawTarget);
  if (!chatId?.startsWith('oc_')) return null;

  const { cfg, agentId } = params;
  const { accountId } = getLarkAccount(cfg, params.accountId ?? undefined);
  const assertRead: (() => void) | undefined = captureChannelReadAuthority();
  const assertCurrent = () => {
    params.assertDirectAdapterHandoff?.();
    assertRead?.();
  };
  assertCurrent();
  const chat = await getChatInfo({ cfg, accountId, chatId });
  assertCurrent();
  if (chat?.chatMode !== 'p2p') return null;

  let membership: Awaited<ReturnType<typeof listChatMembersFeishu>>;
  try {
    membership = await listChatMembersFeishu({ cfg, accountId, chatId });
  } catch {
    assertCurrent();
    return null;
  }
  assertCurrent();
  if (membership.hasMore || membership.members.length !== 1) return null;
  const peerId = membership.members[0].memberId.trim();
  if (!peerId.startsWith('ou_')) return null;

  return buildChannelOutboundSessionRoute({
    cfg,
    agentId,
    channel: 'feishu',
    accountId,
    recipientSessionExact: true,
    peer: { kind: 'direct', id: peerId },
    chatType: 'direct',
    from: `feishu:${peerId}`,
    to: `chat:${chatId}`,
  });
}

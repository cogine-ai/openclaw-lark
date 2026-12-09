import {
  type ChannelOutboundSessionRouteParams,
  buildChannelOutboundSessionRoute,
  stripChannelTargetPrefix,
} from 'openclaw/plugin-sdk/channel-core';
// @ts-expect-error OpenClaw 10.6 ships this SDK runtime entry without declarations.
import { captureChannelReadAuthority } from 'openclaw/plugin-sdk/fetch-runtime';
import { getLarkAccount } from '../../core/accounts';
import { getChatInfo } from '../../core/chat-info-cache';
import { detectIdType, encodeFeishuRouteTarget, parseFeishuRouteTarget } from '../../core/targets';
import { listChatMembersFeishu } from './chat-manage';

/** Use the inbound peer for a verified DM while preserving Feishu delivery addresses. */
export async function resolveFeishuOutboundSessionRoute(
  params: ChannelOutboundSessionRouteParams & { assertDirectAdapterHandoff?: () => void },
): Promise<ReturnType<typeof buildChannelOutboundSessionRoute> | null> {
  const rawTarget = stripChannelTargetPrefix(params.target, 'feishu', 'lark');
  const target = parseFeishuRouteTarget(rawTarget);
  const id = stripChannelTargetPrefix(target.target, 'chat', 'user', 'open_id', 'group', 'channel');
  const type = detectIdType(id);
  if (!type) return null;

  const { cfg, agentId } = params;
  const { accountId } = getLarkAccount(cfg, params.accountId ?? undefined);
  const to = encodeFeishuRouteTarget({ ...target, target: `${type === 'chat_id' ? 'chat' : 'user'}:${id}` });
  const buildRoute = (kind: 'direct' | 'group', peerId: string, recipientSessionExact = false) =>
    buildChannelOutboundSessionRoute({
      cfg,
      agentId,
      channel: 'feishu',
      accountId,
      recipientSessionExact,
      peer: { kind, id: peerId },
      chatType: kind,
      from: kind === 'direct' ? `feishu:${peerId}` : `feishu:group:${peerId}`,
      to,
    });
  if (type !== 'chat_id') return buildRoute('direct', id);

  const chatId = id;
  const assertRead: (() => void) | undefined = captureChannelReadAuthority();
  const assertCurrent = () => {
    params.assertDirectAdapterHandoff?.();
    assertRead?.();
  };
  assertCurrent();
  const chat = await getChatInfo({ cfg, accountId, chatId });
  assertCurrent();
  if (chat?.chatMode !== 'p2p') return buildRoute('group', chatId);

  let membership: Awaited<ReturnType<typeof listChatMembersFeishu>>;
  try {
    membership = await listChatMembersFeishu({ cfg, accountId, chatId });
  } catch {
    assertCurrent();
    return buildRoute('direct', chatId);
  }
  assertCurrent();
  if (membership.hasMore || membership.members.length !== 1) return buildRoute('direct', chatId);
  const peerId = membership.members[0].memberId.trim();
  return peerId.startsWith('ou_') ? buildRoute('direct', peerId, true) : buildRoute('direct', chatId);
}

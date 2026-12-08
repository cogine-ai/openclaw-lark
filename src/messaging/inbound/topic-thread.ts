import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { getChatInfo } from '../../core/chat-info-cache';
import { getMessageFeishu } from '../shared/message-lookup';

/** Native topic quote replies can omit thread_id even though the provider can return it. */
export async function resolveNativeTopicThreadId(params: {
  cfg: OpenClawConfig;
  accountId: string;
  chatId: string;
  chatType?: string;
  messageId: string;
  threadId?: string;
  threadSession?: boolean;
}): Promise<string | undefined> {
  const { cfg, accountId, chatId, chatType, messageId, threadId, threadSession } = params;
  if (threadId) return threadId;
  if (chatType !== 'group' || !threadSession || !messageId.startsWith('om_')) return undefined;

  const chat = await getChatInfo({ cfg, accountId, chatId });
  if (chat?.chatMode !== 'topic') return undefined;
  try {
    const message = await getMessageFeishu({ cfg, accountId, messageId });
    return message?.chatId === chatId ? message.threadId : undefined;
  } catch {
    return undefined;
  }
}

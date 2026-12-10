import { describe, expect, it } from 'vitest';
import { parseMessageEvent } from '../src/messaging/inbound/parse';
import type { FeishuMessageEvent } from '../src/messaging/types';

function event(kind: 'text' | 'post', content: unknown): FeishuMessageEvent {
  return {
    sender: { sender_id: { open_id: 'ou_sender' } },
    message: {
      message_type: kind,
      chat_type: 'group',
      chat_id: 'oc_chat',
      message_id: 'om_message',
      content: JSON.stringify(content),
      mentions: [
        { key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Bot' },
        { key: '@_user_2', id: { open_id: 'ou_member' }, name: 'Member Name' },
      ],
    },
  } as FeishuMessageEvent;
}

describe('Feishu sender command text', () => {
  it.each([
    ['@_user_1: /status', '/status'],
    ['@_user_1，/new', '/new'],
    ['@_user_2: /status', ': /status'],
    ['hello @_user_1: /status', 'hello  : /status'],
  ])('projects %s using the leading bot mention rule', async (text, commandText) => {
    const parsed = await parseMessageEvent(event('text', { text }), 'ou_bot');
    expect(parsed.commandText).toBe(commandText);
  });

  it('excludes native mention names and keeps the sender’s original line breaks', async () => {
    const parsed = await parseMessageEvent(event('text', { text: '@_user_1 /status\n@_user_2 Note' }), 'ou_bot');
    expect(parsed.content).toContain('@Member Name');
    expect(parsed.commandText).toBe('/status\n  Note');
  });

  it('excludes rich-text mention labels even when they lack a mention entry', async () => {
    const parsed = await parseMessageEvent(event('post', {
      content: [[
        { tag: 'at', user_id: 'ou_unlisted', user_name: 'Other Member' },
        { tag: 'text', text: ' /status' },
      ]],
    }));
    expect(parsed.content).toContain('@Other Member');
    expect(parsed.commandText).toBe('/status');
  });
});

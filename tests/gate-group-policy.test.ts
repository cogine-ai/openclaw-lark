import { resolveChannelGroupPolicy, resolveChannelGroupRequireMention } from 'openclaw/plugin-sdk/channel-policy';
import type { OpenClawConfig, PluginRuntime } from 'openclaw/plugin-sdk/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { getLarkAccount } from '../src/core/accounts';
import { setLarkRuntime } from '../src/core/runtime-store';
import type { FeishuConfig } from '../src/core/types';
import { checkMessageGate } from '../src/messaging/inbound/gate';

// Exercise the SDK's real group matching, including sender-only lists and wildcard groups.
beforeAll(() => {
  setLarkRuntime({
    channel: {
      groups: {
        resolveGroupPolicy: resolveChannelGroupPolicy,
        resolveRequireMention: resolveChannelGroupRequireMention,
      },
    },
  } as PluginRuntime);
});

function check(
  feishu: Record<string, unknown>,
  {
    defaults,
    senderId = 'ou_other',
    bot = false,
    click = false,
  }: {
    defaults?: FeishuConfig['groupPolicy'];
    senderId?: string;
    bot?: boolean;
    click?: boolean;
  } = {},
) {
  const cfg: OpenClawConfig = { channels: { defaults: { groupPolicy: defaults }, feishu } };
  const account = getLarkAccount(cfg, 'test');
  return checkMessageGate({
    account,
    accountFeishuCfg: account.config,
    accountScopedCfg: { channels: { ...cfg.channels, feishu: account.config } },
    ctx: {
      chatId: 'oc_test',
      chatType: 'group',
      messageId: 'om_test',
      senderId,
      senderIsBot: bot,
      content: 'hello',
      contentType: 'text',
      resources: [],
      mentionAll: false,
      mentions: click ? [] : [{ key: '@_1', openId: 'ou_bot', name: 'Bot', isBot: true }],
      rawMessage: {} as never,
      rawSender: { sender_id: { open_id: senderId }, sender_type: bot ? 'bot' : 'user' },
    },
    mentionSatisfied: click,
    log: () => {},
  });
}

describe('Feishu group admission', () => {
  it('requires a listed group by default, even for a mention, button or bot', async () => {
    for (const options of [{}, { click: true }, { bot: true }]) {
      expect((await check({}, options)).reason).toBe('group_not_allowed');
    }
  });

  it('respects account, channel and shared policies in that order', async () => {
    expect((await check({}, { defaults: 'open' })).allowed).toBe(true);
    expect((await check({ groups: { oc_test: {} } }, { defaults: 'disabled' })).allowed).toBe(false);
    expect((await check({ groupPolicy: 'open' }, { defaults: 'disabled' })).allowed).toBe(true);
    expect((await check({ groupPolicy: 'disabled', accounts: { test: { groupPolicy: 'open' } } })).allowed).toBe(true);
  });

  it('keeps group-only lists independent of sender lists', async () => {
    expect((await check({ groups: { OC_TEST: {} } })).allowed).toBe(true);
    expect((await check({ groups: { '*': {} } })).allowed).toBe(true);
    expect((await check({ groups: { oc_other: {} } })).allowed).toBe(false);
    expect((await check({ groupPolicy: 'allowlist', groups: { oc_test: {} } })).reason).toBe('sender_not_allowed');
  });

  it.each([
    { groupAllowFrom: ['ou_allowed'] },
    { groups: { oc_test: { allowFrom: ['ou_allowed'] } } },
    { groups: { '*': { allowFrom: ['ou_allowed'] } } },
  ])('applies configured sender IDs without requiring an explicit policy (%j)', async (config) => {
    expect((await check(config, { senderId: 'ou_allowed' })).allowed).toBe(true);
    expect((await check(config)).reason).toBe('sender_not_allowed');
    expect((await check(config, { click: true })).reason).toBe('sender_not_allowed');
  });

  it('preserves explicit open and per-group sender overrides', async () => {
    expect((await check({ groupPolicy: 'open', groupAllowFrom: ['ou_allowed'] })).allowed).toBe(true);
    expect((await check({ groupPolicy: 'allowlist', groups: { oc_test: { groupPolicy: 'open' } } })).allowed).toBe(
      true,
    );
  });

  it('honors matching legacy chat IDs without opening other groups', async () => {
    expect((await check({ groupAllowFrom: ['oc_test'] })).allowed).toBe(true);
    expect((await check({ groupAllowFrom: ['oc_test'], groupPolicy: 'allowlist' })).allowed).toBe(true);
    expect((await check({ groupAllowFrom: ['oc_other'] })).reason).toBe('group_not_allowed');
  });

  it('applies both restrictions when legacy chat IDs and sender IDs coexist', async () => {
    const mixed = { groupAllowFrom: ['oc_test', 'ou_allowed'] };
    expect((await check(mixed, { senderId: 'ou_allowed' })).allowed).toBe(true);
    expect((await check(mixed)).reason).toBe('sender_not_allowed');
    const other = { groupAllowFrom: ['oc_other', 'ou_allowed'] };
    expect((await check(other, { senderId: 'ou_allowed' })).reason).toBe('group_not_allowed');
  });

  it('never lets legacy chat IDs reopen disabled groups', async () => {
    const legacy = { groupAllowFrom: ['oc_test'] };
    for (const options of [{}, { bot: true }, { click: true }]) {
      expect((await check({ ...legacy, groupPolicy: 'disabled' }, options)).reason).toBe('group_not_allowed');
      expect((await check(legacy, { ...options, defaults: 'disabled' })).reason).toBe('group_not_allowed');
    }
    expect((await check({ ...legacy, groups: { oc_test: { enabled: false } } })).reason).toBe('group_disabled');
    const disabledSenders = { ...legacy, groups: { oc_test: { groupPolicy: 'disabled' } } };
    expect((await check(disabledSenders)).reason).toBe('sender_not_allowed');
    expect((await check(disabledSenders, { click: true })).reason).toBe('sender_not_allowed');
  });
});

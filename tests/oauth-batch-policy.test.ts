import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppGrantedScopes } from '../src/core/app-scope-checker';
import { withTicket } from '../src/core/lark-ticket';
import { triggerOnboarding } from '../src/tools/onboarding-auth';
import { registerFeishuOAuthBatchAuthTool } from '../src/tools/oauth-batch-auth';
import { executeAuthorize } from '../src/tools/oauth';

vi.mock('../src/core/app-scope-checker', () => ({ getAppGrantedScopes: vi.fn() }));
vi.mock('../src/core/app-owner-fallback', () => ({ getAppOwnerFallback: async () => 'ou_owner' }));
vi.mock('../src/core/lark-client', () => ({ LarkClient: { fromAccount: () => ({ sdk: {} }) } }));
vi.mock('../src/core/token-store', () => ({ getStoredToken: async () => null }));
vi.mock('../src/tools/oauth', () => ({ executeAuthorize: vi.fn() }));

const blockedScopes = Array.from({ length: 100 }, (_, i) => `fixture:blocked_${i}`);
const allowedScope = 'calendar:calendar.event:read';
const cfg: OpenClawConfig = {
  channels: {
    feishu: {
      appId: 'fixture-app',
      appSecret: 'fixture-secret',
      uat: { blockedScopes },
    },
  },
};
const ticket = {
  accountId: 'default',
  senderOpenId: 'ou_owner',
  chatId: 'oc_fixture',
  messageId: 'om_fixture',
  startTime: 0,
};

async function runBatchTool() {
  const registerTool = vi.fn<(tool: { execute: (id: string, params: unknown) => Promise<unknown> }) => void>();
  registerFeishuOAuthBatchAuthTool({ config: cfg, logger: {}, registerTool } as unknown as OpenClawPluginApi);
  return withTicket(ticket, () => registerTool.mock.calls[0][0].execute('fixture-call', {}));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAppGrantedScopes).mockResolvedValue([...blockedScopes, allowedScope]);
  vi.mocked(executeAuthorize).mockResolvedValue({ content: [], details: {} });
});

describe('batch OAuth policy', () => {
  it('uses the permitted scope when the first 100 scopes are blocked during onboarding', async () => {
    await triggerOnboarding({ cfg, userOpenId: 'ou_owner', accountId: 'default' });
    expect(executeAuthorize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scope: allowedScope, totalAppScopes: 1 }),
    );
  });

  it('uses the permitted scope when the first 100 scopes are blocked in the batch tool', async () => {
    await runBatchTool();
    expect(executeAuthorize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scope: allowedScope, totalAppScopes: 1 }),
    );
  });

  it('reports a policy refusal when no scopes are eligible in the batch tool', async () => {
    vi.mocked(getAppGrantedScopes).mockResolvedValue(blockedScopes);
    await expect(runBatchTool()).resolves.toMatchObject({ details: { error: 'uat_scope_blocked' } });
    expect(executeAuthorize).not.toHaveBeenCalled();
  });
});

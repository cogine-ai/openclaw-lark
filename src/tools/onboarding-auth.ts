/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Onboarding 预授权模块。
 *
 * 配对后自动发起 OAuth Device Flow，引导应用 owner 完成用户授权。
 * 仅当配对用户 === 应用 owner 时触发。
 *
 * 飞书限制：单次 OAuth 最多 100 个 scope。
 * 超过 100 个时自动分批处理，每批授权完成后自动发起下一批（链式触发）。
 */

import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { getLarkAccount } from '../core/accounts';
import { LarkClient, getResolvedConfig } from '../core/lark-client';
import { getAppGrantedScopes } from '../core/app-scope-checker';
import { getAppOwnerFallback } from '../core/app-owner-fallback';
import { larkLogger } from '../core/lark-logger';
import { filterSensitiveScopes } from '../core/tool-scopes';
import { filterScopesByPolicy, resolveUatPolicy } from '../core/uat-policy';
import { executeAuthorize } from './oauth';

const log = larkLogger('tools/onboarding-auth');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_SCOPES_PER_BATCH = 100;

export type OnboardingAuthResult =
  | 'auth_sent'
  | 'auth_not_sent'
  | 'uat_disabled'
  | 'no_eligible_scopes'
  | 'already_authorized';

// ---------------------------------------------------------------------------
// Trigger onboarding
// ---------------------------------------------------------------------------

/**
 * 配对后触发 onboarding OAuth 授权。
 *
 * 流程：
 *   1. 检查 userOpenId === 应用 owner，不匹配则静默跳过
 *   2. 读取应用已开通的 user scope 列表
 *   3. 分批处理（每批最多 100 个），第一批直接发起 OAuth Device Flow
 *   4. 每批授权完成后通过 onAuthComplete 回调自动发起下一批
 */
export async function triggerOnboarding(params: {
  cfg: OpenClawConfig;
  userOpenId: string;
  accountId: string;
}): Promise<OnboardingAuthResult> {
  const { cfg, userOpenId, accountId } = params;

  const initialCfg = getResolvedConfig(cfg);
  const acct = getLarkAccount(initialCfg, accountId);
  if (!acct.configured || !acct.enabled) {
    log.warn(`account ${accountId} unavailable, skipping`);
    return 'auth_not_sent';
  }
  const policy = resolveUatPolicy(acct.config);
  if (!policy.enabled) return 'uat_disabled';

  const sdk = LarkClient.fromAccount(acct).sdk;
  const { appId } = acct;

  // 1. 检查 userOpenId === 应用 owner（统一走 getAppOwnerFallback）
  const ownerOpenId = await getAppOwnerFallback(acct, sdk);
  if (!ownerOpenId) {
    log.info(`app ${appId} has no owner info, skipping`);
    return 'auth_not_sent';
  }
  if (userOpenId !== ownerOpenId) {
    log.info(`user ${userOpenId} is not app owner (${ownerOpenId}), skipping`);
    return 'auth_not_sent';
  }

  log.info(`user ${userOpenId} is app owner, starting OAuth`);

  // 3. 动态获取应用已开通的 user scope 列表
  let allUserScopes: string[];
  try {
    allUserScopes = await getAppGrantedScopes(sdk, appId, 'user');
  } catch (err) {
    log.warn(`failed to get app granted scopes: ${err}`);
    return 'auth_not_sent';
  }

  // Only eligible scopes count towards the batch limit.
  allUserScopes = filterScopesByPolicy(policy, filterSensitiveScopes(allUserScopes)).allowed;

  if (allUserScopes.length === 0) {
    log.info('no user scopes configured, skipping');
    return 'no_eligible_scopes';
  }

  // 5. 链式发起授权（第一批同步发起，后续批次由 onAuthComplete 回调触发）
  const startBatch = async (remainingScopes: string[], alreadyGranted: number): Promise<OnboardingAuthResult> => {
    if (remainingScopes.length === 0) {
      log.info('all batches completed');
      return 'already_authorized';
    }

    const currentCfg = getResolvedConfig(initialCfg);
    const account = getLarkAccount(currentCfg, accountId);
    if (!account.configured || !account.enabled || account.appId !== appId || account.brand !== acct.brand) {
      log.info('Feishu account changed before authorization batch, stopping');
      return 'auth_not_sent';
    }
    const currentPolicy = resolveUatPolicy(account.config);
    if (!currentPolicy.enabled) return 'uat_disabled';

    // Re-evaluate all remaining scopes before selecting and sending this batch.
    const { allowed } = filterScopesByPolicy(currentPolicy, remainingScopes);
    if (allowed.length === 0) return 'no_eligible_scopes';
    const batch = allowed.slice(0, MAX_SCOPES_PER_BATCH);
    const remaining = allowed.slice(batch.length);
    const totalAppScopes = alreadyGranted + allowed.length;
    const totalBatches = Math.ceil(totalAppScopes / MAX_SCOPES_PER_BATCH);
    const batchNumber = Math.floor(alreadyGranted / MAX_SCOPES_PER_BATCH) + 1;

    let batchInfo = '';
    if (totalBatches > 1) {
      batchInfo =
        `\n\n📋 授权进度：第 ${batchNumber}/${totalBatches} 批` +
        `（本批 ${batch.length} 个权限，共 ${totalAppScopes} 个）`;
      if (remaining.length > 0) {
        batchInfo += `\n授权完成后将自动发起下一批。`;
      } else {
        batchInfo += `\n这是最后一批。`;
      }
    }

    const ticket = {
      messageId: `onboarding:${Date.now()}`,
      chatId: userOpenId,
      accountId,
      startTime: Date.now(),
      senderOpenId: userOpenId,
      chatType: 'p2p' as const,
    };

    log.info(`starting batch ${batchNumber}/${totalBatches}, scopes=${batch.length}`);

    try {
      let nextResult: OnboardingAuthResult = 'auth_not_sent';
      const result = await executeAuthorize({
        account,
        senderOpenId: userOpenId,
        scope: batch.join(' '),
        isBatchAuth: true,
        totalAppScopes,
        alreadyGranted,
        batchInfo,
        skipSyntheticMessage: true,
        cfg: currentCfg,
        ticket,
        onAuthComplete: async () => {
          log.info(`batch ${batchNumber}/${totalBatches} auth completed`);
          nextResult = await startBatch(remaining, alreadyGranted + batch.length);
        },
      });
      const details = result.details as { awaiting_authorization?: boolean; authorized?: boolean } | undefined;
      if (details?.awaiting_authorization === true) return 'auth_sent';
      // A cached grant can complete this batch inline and start the next one.
      return details?.authorized === true ? nextResult : 'auth_not_sent';
    } catch (err) {
      log.error(`batch ${batchNumber} failed: ${err}`);
      return 'auth_not_sent';
    }
  };

  return startBatch(allUserScopes, 0);
}

/**
 * Copyright (c) 2026 ByteDance Ltd. and/or its affiliates
 * SPDX-License-Identifier: MIT
 *
 * Converter for "text" message type.
 */

import type { ContentConverterFn } from './types';
import { projectCommandText, resolveMentions } from './content-converter-helpers';
import { safeParse } from './utils';

export const convertText: ContentConverterFn = (raw, ctx) => {
  const parsed = safeParse(raw) as { text?: string } | undefined;
  const text = typeof parsed?.text === 'string' ? parsed.text : raw;
  return {
    content: resolveMentions(text, ctx),
    commandText: projectCommandText(text, ctx),
    resources: [],
  };
};

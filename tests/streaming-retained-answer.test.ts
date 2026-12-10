import { beforeEach, expect, it, vi } from 'vitest';
import { StreamingCardController } from '../src/card/streaming-card-controller';
import { updateCardKitCard } from '../src/card/cardkit';

vi.mock('../src/card/cardkit', () => ({
  createCardEntity: vi.fn().mockResolvedValue('fixture-card'),
  sendCardByCardId: vi.fn().mockResolvedValue({ messageId: 'om_fixture' }),
  setCardStreamingMode: vi.fn().mockResolvedValue(undefined),
  streamCardContent: vi.fn().mockResolvedValue(undefined),
  updateCardKitCard: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => vi.clearAllMocks());

it.each([
  ['The answer is B.', 'I will check.\n\nThe answer is B.'],
  ['Updated answer: C.', 'Updated answer: C.'],
])('renders the authoritative final without repeating a streamed answer (%s)', async (finalText, expectedText) => {
  const controller = new StreamingCardController({
    cfg: {},
    accountId: 'default',
    agentId: 'main',
    sessionKey: 'agent:main:feishu:direct:ou_fixture',
    chatId: 'oc_fixture',
    replyToMessageId: 'om_parent',
    replyInThread: false,
    toolUseDisplay: { mode: 'off', showToolUse: false, showToolResultDetails: false, showFullPaths: false },
    resolvedFooter: { status: false, elapsed: false, model: false, tokens: false, cache: false, context: false },
  });
  controller.onAssistantMessageStart();
  await controller.onPartialReply({ text: 'I will check.' });
  controller.onAssistantMessageStart();
  await controller.onPartialReply({ text: 'The answer is B.' });
  controller.onAssistantMessageStart();
  await controller.onPartialReply({ text: 'NO_REPLY' });
  await controller.onDeliver({ text: finalText }, true);
  controller.markFullyComplete();
  await controller.onIdle();

  expect(updateCardKitCard).toHaveBeenCalledOnce();
  const { card } = vi.mocked(updateCardKitCard).mock.calls[0][0];
  expect(card).toMatchObject({ body: { elements: expect.arrayContaining([
    expect.objectContaining({ content: expectedText }),
  ]) } });
});

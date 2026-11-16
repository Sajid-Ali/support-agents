import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ClassificationAgent } from './classification.agent.js';

import type { LlmProvider } from '../../llm/interfaces/llm-provider.interface.js';
import type { SupportContext } from '../shared/interfaces/support-context.interface.js';

describe('ClassificationAgent', () => {
  let agent: ClassificationAgent;
  let llmProvider: {
    generateText: ReturnType<typeof vi.fn>;
  };

  const context: SupportContext = {
    requestId: 'test-request-id',
    customerMessage: 'Please check transaction 123456.',
    currentStep: 'classification',
    completedSteps: [],
    requiresHumanReview: false,
  };

  const validClassification = {
    intent: 'check_transaction_status',
    category: 'transaction_issue',
    priority: 'medium',
    transaction_type: 'international',
    entities: {
      transaction_id: '123456',
      amount: null,
      currency: null,
    },
    requires_investigation: true,
    missing_information: [],
  };

  beforeEach(() => {
    llmProvider = {
      generateText: vi.fn(),
    };

    agent = new ClassificationAgent(llmProvider as unknown as LlmProvider);
  });

  it('should classify a customer message successfully', async () => {
    llmProvider.generateText.mockResolvedValue(
      JSON.stringify(validClassification),
    );

    await agent.onModuleInit();

    const result = await agent.execute(context);

    expect(llmProvider.generateText).toHaveBeenCalledOnce();

    expect(llmProvider.generateText).toHaveBeenCalledWith({
      systemPrompt: expect.any(String),
      userPrompt: context.customerMessage,
      responseSchema: expect.any(Object),
    });

    expect(result).toEqual(validClassification);
  });

  it('should reject malformed JSON responses', async () => {
    llmProvider.generateText.mockResolvedValue('invalid json');

    await agent.onModuleInit();

    await expect(agent.execute(context)).rejects.toThrow();
  });

  it('should reject responses that do not match the classification schema', async () => {
    llmProvider.generateText.mockResolvedValue(
      JSON.stringify({
        ...validClassification,
        priority: 'urgent',
      }),
    );

    await agent.onModuleInit();

    await expect(agent.execute(context)).rejects.toThrow();
  });

  it('should propagate LLM provider errors', async () => {
    llmProvider.generateText.mockRejectedValue(
      new Error('LLM provider unavailable'),
    );

    await agent.onModuleInit();

    await expect(agent.execute(context)).rejects.toThrow(
      'LLM provider unavailable',
    );
  });
});

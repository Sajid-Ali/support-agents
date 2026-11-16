import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OrchestratorAgent } from './orchestrator.agent.js';

import type { ClassificationAgent } from '../classification/classification.agent.js';
import type { InvestigationAgent } from '../investigation/investigation.agent.js';
import type { ResolutionAgent } from '../resolution/resolution.agent.js';

import type { ClassificationResult } from '../classification/classification.schema.js';
import type { InvestigationResult } from '../investigation/investigation.schema.js';
import type { ResolutionResult } from '../resolution/resolution.schema.js';

describe('OrchestratorAgent', () => {
  let orchestrator: OrchestratorAgent;

  let classificationAgent: {
    execute: ReturnType<typeof vi.fn>;
  };

  let investigationAgent: {
    execute: ReturnType<typeof vi.fn>;
  };

  let resolutionAgent: {
    execute: ReturnType<typeof vi.fn>;
  };

  const createClassification = (
    overrides: Partial<ClassificationResult> = {},
  ): ClassificationResult => ({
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
    ...overrides,
  });

  const createInvestigation = (
    overrides: Partial<InvestigationResult> = {},
  ): InvestigationResult => ({
    status: 'investigated',
    transaction: {
      transaction_id: '123456',
      transaction_status: 'pending',
      amount: 1500,
      currency: 'SAR',
      transaction_type: 'international',
    },
    findings: 'Transaction is currently pending.',
    next_action: 'Inform the customer about the pending status.',
    requires_human_review: false,
    ...overrides,
  });

  const createResolution = (): ResolutionResult => ({
    customer_response: 'Your transaction is currently pending.',
  });

  beforeEach(() => {
    classificationAgent = {
      execute: vi.fn(),
    };

    investigationAgent = {
      execute: vi.fn(),
    };

    resolutionAgent = {
      execute: vi.fn(),
    };

    orchestrator = new OrchestratorAgent(
      classificationAgent as unknown as ClassificationAgent,
      investigationAgent as unknown as InvestigationAgent,
      resolutionAgent as unknown as ResolutionAgent,
    );
  });

  it('should execute the complete support workflow in the correct order', async () => {
    classificationAgent.execute.mockResolvedValue(createClassification());
    investigationAgent.execute.mockResolvedValue(createInvestigation());
    resolutionAgent.execute.mockResolvedValue(createResolution());

    const result = await orchestrator.execute(
      'Please check transaction 123456.',
    );

    expect(classificationAgent.execute).toHaveBeenCalledOnce();
    expect(investigationAgent.execute).toHaveBeenCalledOnce();
    expect(resolutionAgent.execute).toHaveBeenCalledOnce();

    expect(
      classificationAgent.execute.mock.invocationCallOrder[0],
    ).toBeLessThan(investigationAgent.execute.mock.invocationCallOrder[0]);

    expect(investigationAgent.execute.mock.invocationCallOrder[0]).toBeLessThan(
      resolutionAgent.execute.mock.invocationCallOrder[0],
    );

    expect(result.classification?.intent).toBe('check_transaction_status');

    expect(result.investigation?.status).toBe('investigated');

    expect(result.resolution.customer_response).toBe(
      'Your transaction is currently pending.',
    );

    expect(result.resolution.requires_human_review).toBe(false);
    expect(result.request_id).toBeDefined();
  });

  it('should skip transaction investigation when it is not required', async () => {
    classificationAgent.execute.mockResolvedValue(
      createClassification({
        intent: 'other',
        category: 'other',
        requires_investigation: false,
        entities: {
          transaction_id: null,
          amount: null,
          currency: null,
        },
      }),
    );

    resolutionAgent.execute.mockResolvedValue({
      customer_response: 'Hello! How can I help you today?',
    });

    const result = await orchestrator.execute('Hello!');

    expect(classificationAgent.execute).toHaveBeenCalledOnce();
    expect(investigationAgent.execute).not.toHaveBeenCalled();
    expect(resolutionAgent.execute).toHaveBeenCalledOnce();

    expect(result.investigation?.status).toBe('not_required');
    expect(result.resolution.customer_response).toBe(
      'Hello! How can I help you today?',
    );
  });

  it('should escalate failed transactions for human review', async () => {
    classificationAgent.execute.mockResolvedValue(createClassification());

    investigationAgent.execute.mockResolvedValue(
      createInvestigation({
        transaction: {
          transaction_id: '123456',
          transaction_status: 'failed',
          amount: 1500,
          currency: 'SAR',
          transaction_type: 'international',
        },
        findings: 'Transaction failed.',
        next_action: 'Escalate for manual review.',
        requires_human_review: true,
      }),
    );

    resolutionAgent.execute.mockResolvedValue({
      customer_response:
        'Your transaction failed. Our support team will review it.',
    });

    const result = await orchestrator.execute('My transaction 123456 failed.');

    expect(investigationAgent.execute).toHaveBeenCalledOnce();
    expect(resolutionAgent.execute).toHaveBeenCalledOnce();

    expect(resolutionAgent.execute.mock.invocationCallOrder[0]).toBeGreaterThan(
      investigationAgent.execute.mock.invocationCallOrder[0],
    );

    expect(result.investigation?.transaction.transaction_status).toBe('failed');

    expect(result.resolution.requires_human_review).toBe(true);
  });

  it('should handle requests that need a transaction ID', async () => {
    classificationAgent.execute.mockResolvedValue(
      createClassification({
        entities: {
          transaction_id: null,
          amount: null,
          currency: null,
        },
      }),
    );

    investigationAgent.execute.mockResolvedValue(
      createInvestigation({
        status: 'needs_more_information',
        transaction: {
          transaction_id: null,
          transaction_status: 'unknown',
          amount: null,
          currency: null,
          transaction_type: 'unknown',
        },
        findings: 'Transaction ID is missing.',
        next_action: 'Ask the customer for the transaction ID.',
      }),
    );

    resolutionAgent.execute.mockResolvedValue({
      customer_response:
        'Please provide your transaction ID so we can investigate.',
    });

    const result = await orchestrator.execute(
      'Can you check my transaction status?',
    );

    expect(investigationAgent.execute).toHaveBeenCalledOnce();
    expect(result.investigation?.status).toBe('needs_more_information');

    expect(result.resolution.customer_response).toBe(
      'Please provide your transaction ID so we can investigate.',
    );
  });

  it('should generate a unique request ID for each request', async () => {
    classificationAgent.execute.mockResolvedValue(
      createClassification({
        intent: 'other',
        category: 'other',
        requires_investigation: false,
      }),
    );

    resolutionAgent.execute.mockResolvedValue(createResolution());

    const firstResult = await orchestrator.execute('Hello');
    const secondResult = await orchestrator.execute('Hello again');

    expect(firstResult.request_id).toBeDefined();
    expect(secondResult.request_id).toBeDefined();
    expect(firstResult.request_id).not.toBe(secondResult.request_id);
  });
});

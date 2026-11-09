import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import {
  InvestigationResult,
  InvestigationSchema,
} from './investigation.schema.js';
import { ToolExecutor } from '../../tools/tool-executor.service.js';
import { LLM_PROVIDER } from '../../llm/interfaces/llm-provider.interface.js';
import type { LlmProvider } from '../../llm/interfaces/llm-provider.interface.js';
import { SupportContext } from '../shared/interfaces/support-context.interface.js';
import { getTransactionByIdDeclaration } from '../../tools/transactions/transaction.tools.js';

const TransactionToolResultSchema = z.union([
  z.object({
    transactionId: z.string(),
    status: z.enum(['completed', 'pending', 'failed']),
    amount: z.number(),
    currency: z.string(),
    transactionType: z.enum(['domestic', 'international']),
  }),
  z.object({
    found: z.literal(false),
    transaction_id: z.string(),
    message: z.string(),
  }),
]);

@Injectable()
export class InvestigationAgent {
  constructor(
    @Inject(LLM_PROVIDER)
    private readonly llmProvider: LlmProvider,
    private readonly toolExecutor: ToolExecutor,
  ) {}

  async execute(context: SupportContext): Promise<InvestigationResult> {
    const classification = context.classification;

    if (!classification) {
      throw new Error('Classification result is missing from support context.');
    }

    const transactionId = classification?.entities.transaction_id;

    const requiresInvestigation =
      classification.requires_investigation ||
      [
        'check_transaction_status',
        'report_failed_transaction',
        'report_duplicate_transaction',
        'request_refund',
      ].includes(classification.intent);

    if (!requiresInvestigation) {
      return this.createResult({
        status: 'not_required',
        findings: 'No transaction investigation is required.',
        nextAction: 'Continue with the support workflow.',
        transactionId,
      });
    }

    if (!transactionId) {
      return this.createResult({
        status: 'needs_more_information',
        findings: 'A transaction ID is required to investigate this request.',
        nextAction: 'Ask the customer to provide their transaction ID.',
        transactionId: null,
      });
    }

    if (!this.llmProvider.runToolLoop) {
      throw new Error(
        'The configured LLM provider does not support tool calling.',
      );
    }

    const investigationResponse = await this.llmProvider.runToolLoop(
      {
        systemPrompt: [
          'You are a transaction investigation agent.',
          'Your task is to investigate the transaction described in the customer request.',
          'Use get_transaction_by_id when a transaction ID is provided.',
          'Never invent transaction details.',
          'Use only the results returned by available tools.',
          'Do not answer the customer directly.',
          'After receiving the tool result, summarize your findings.',
          'Return valid JSON matching this structure:',
          '{',
          '"status": "investigated" or "not_found",',
          '"transaction": {',
          '"transaction_id": "string or null",',
          '"transaction_status": "completed, pending, failed, or unknown",',
          '"amount": "number or null",',
          '"currency": "string or null",',
          '"transaction_type": "domestic, international, or unknown"',
          '},',
          '"findings": "string",',
          '"next_action": "string",',
          '"requires_human_review": "boolean"',
          '}',
        ].join(' '),
        userPrompt: [
          `Customer message: ${context.customerMessage}`,
          `Classified intent: ${classification.intent}`,
          `Transaction ID: ${transactionId}`,
        ].join('\n'),
      },
      [getTransactionByIdDeclaration],
      async (toolName, args) => {
        if (toolName !== 'get_transaction_by_id') {
          throw new Error(`Unsupported tool: ${toolName}`);
        }

        const toolArgs = z
          .object({
            transaction_id: z.string().min(1),
          })
          .parse(args);

        if (toolArgs.transaction_id !== transactionId) {
          throw new Error('Gemini requested a different transaction ID.');
        }

        const result = await this.toolExecutor.execute(toolName, toolArgs);

        return TransactionToolResultSchema.parse(result);
      },
    );

    return this.parseInvestigationResponse(investigationResponse);
  }

  private createResult(params: {
    status: InvestigationResult['status'];
    findings: string;
    nextAction: string;
    transactionId: string | null;
  }): InvestigationResult {
    return InvestigationSchema.parse({
      status: params.status,
      transaction: {
        transaction_id: params.transactionId,
        transaction_status: 'unknown',
        amount: null,
        currency: null,
        transaction_type: 'unknown',
      },
      findings: params.findings,
      next_action: params.nextAction,
      requires_human_review: false,
    });
  }

  private parseInvestigationResponse(response: string): InvestigationResult {
    const jsonResponse = response
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');

    const parsedResponse: unknown = JSON.parse(jsonResponse);

    const result = InvestigationSchema.parse(parsedResponse);

    return {
      ...result,
      requires_human_review:
        result.requires_human_review ||
        (result.status === 'investigated' &&
          result.transaction.transaction_status === 'failed'),
    };
  }
}

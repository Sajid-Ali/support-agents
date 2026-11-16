import { GoogleGenAI, FunctionCallingConfigMode } from '@google/genai';
import { Logger } from '@nestjs/common';

import type { FunctionDeclaration } from '@google/genai';
import {
  LlmProvider,
  LlmRequest,
  LlmFunctionCall,
  LlmToolResponse,
  LlmToolExecutor,
} from '../interfaces/llm-provider.interface.js';

const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

interface GeminiErrorDetails {
  status?: number;
  code?: string;
  message: string;
}

export class GeminiProvider implements LlmProvider {
  readonly providerName = 'gemini';

  private readonly logger = new Logger(GeminiProvider.name);
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
  ) {
    this.client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 120000,
      },
    });
  }

  async generateText(request: LlmRequest): Promise<string> {
    const startTime = Date.now();

    try {
      this.logger.log(
        '[Gemini] Schema properties:',
        Object.keys(
          (request.responseSchema?.properties as Record<string, unknown>) ?? {},
        ),
      );

      const response = await this.withRetry('generateText', () =>
        this.client.models.generateContent({
          model: this.model,
          contents: request.userPrompt,
          config: {
            systemInstruction: request.systemPrompt,
            responseMimeType: 'application/json',
            responseJsonSchema: request.responseSchema,
            temperature: 0.1,
            maxOutputTokens: 512,
          },
        }),
      );

      this.logger.log(`Request completed in ${Date.now() - startTime}ms`);

      if (!response.text) {
        throw new Error('Gemini returned an empty response');
      }

      return response.text;
    } catch (error) {
      const status = this.getErrorDetails(error).status;

      this.logger.error(
        `Gemini request failed${status ? ` (HTTP ${status})` : ''}`,
        error instanceof Error ? error.stack : String(error),
      );

      throw error;
    }
  }

  async generateWithTools(
    request: LlmRequest,
    tools: FunctionDeclaration[],
  ): Promise<LlmToolResponse> {
    const startTime = Date.now();

    const response = await this.withRetry('generateWithTools', () =>
      this.client.models.generateContent({
        model: this.model,
        contents: request.userPrompt,
        config: {
          systemInstruction: request.systemPrompt,
          tools: [{ functionDeclarations: tools }],
          toolConfig: {
            functionCallingConfig: {
              mode: FunctionCallingConfigMode.AUTO,
            },
          },
          temperature: 0.1,
          maxOutputTokens: 512,
        },
      }),
    );

    this.logger.log(
      `[Gemini] Tool request completed in ${Date.now() - startTime}ms`,
    );

    const functionCalls: LlmFunctionCall[] = (
      response.functionCalls ?? []
    ).flatMap((call) => {
      if (!call.name) {
        return [];
      }

      return [
        {
          name: call.name,
          args: call.args ?? {},
        },
      ];
    });

    return {
      text: response.text,
      functionCalls,
    };
  }

  async runToolLoop(
    request: LlmRequest,
    tools: FunctionDeclaration[],
    executeTool: LlmToolExecutor,
    maxIterations = 3,
  ): Promise<string> {
    const startTime = Date.now();

    const chat = this.client.chats.create({
      model: this.model,
      config: {
        systemInstruction: request.systemPrompt,
        tools: [{ functionDeclarations: tools }],
        toolConfig: {
          functionCallingConfig: {
            mode: FunctionCallingConfigMode.AUTO,
          },
        },
        temperature: 0.1,
        maxOutputTokens: 512,
      },
    });

    let response = await chat.sendMessage({
      message: request.userPrompt,
    });

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      const functionCalls = response.functionCalls ?? [];

      if (functionCalls.length === 0) {
        if (!response.text) {
          throw new Error('Gemini returned an empty final response.');
        }

        this.logger.log(
          `[Gemini] Tool loop completed in ${Date.now() - startTime}ms`,
        );

        return response.text;
      }

      const functionResponses = [];

      for (const call of functionCalls) {
        if (!call.name) {
          throw new Error('Gemini returned a function call without a name.');
        }

        this.logger.log(`[Gemini] Executing tool: ${call.name}`);

        const result = await executeTool(call.name, call.args ?? {});

        functionResponses.push({
          functionResponse: {
            name: call.name,
            ...(call.id ? { id: call.id } : {}),
            response: { result },
          },
        });
      }

      response = await chat.sendMessage({
        message: functionResponses,
      });
    }

    if (response.functionCalls?.length) {
      throw new Error(
        `Gemini exceeded the maximum of ${maxIterations} tool iterations.`,
      );
    }

    if (!response.text) {
      throw new Error('Gemini returned an empty final response.');
    }

    return response.text;
  }

  private getErrorDetails(error: unknown): GeminiErrorDetails {
    const details =
      typeof error === 'object' && error !== null
        ? (error as {
            status?: unknown;
            code?: unknown;
            message?: unknown;
            cause?: unknown;
          })
        : undefined;

    const cause =
      typeof details?.cause === 'object' && details.cause !== null
        ? (details.cause as { code?: unknown })
        : undefined;

    return {
      status: typeof details?.status === 'number' ? details.status : undefined,
      code:
        typeof details?.code === 'string'
          ? details.code
          : typeof cause?.code === 'string'
            ? cause.code
            : undefined,
      message:
        error instanceof Error
          ? error.message
          : typeof details?.message === 'string'
            ? details.message
            : String(error),
    };
  }

  private isRetryableError(error: unknown): boolean {
    const { status, code, message } = this.getErrorDetails(error);

    if (status !== undefined) {
      return RETRYABLE_STATUS_CODES.has(status);
    }

    const retryableCodes = [
      'ETIMEDOUT',
      'ECONNRESET',
      'ECONNREFUSED',
      'EAI_AGAIN',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
    ];

    return (
      (code !== undefined && retryableCodes.includes(code)) ||
      message.toLowerCase().includes('fetch failed') ||
      message.toLowerCase().includes('timed out')
    );
  }

  private async withRetry<T>(
    operationName: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
      const startTime = Date.now();

      try {
        const result = await operation();

        if (attempt > 1) {
          this.logger.log(
            `[Gemini] ${operationName} succeeded on attempt ${attempt}`,
          );
        }

        this.logger.debug(
          `[Gemini] ${operationName} completed in ${Date.now() - startTime}ms`,
        );

        return result;
      } catch (error) {
        const { status, message } = this.getErrorDetails(error);

        const shouldRetry =
          attempt < MAX_RETRY_ATTEMPTS && this.isRetryableError(error);

        this.logger.warn(
          `[Gemini] ${operationName} failed on attempt ${attempt}/${MAX_RETRY_ATTEMPTS}` +
            `${status ? ` (HTTP ${status})` : ''}: ${message}`,
        );

        if (!shouldRetry) {
          throw error;
        }

        const delay = RETRY_DELAY_MS * 2 ** (attempt - 1);

        this.logger.log(`[Gemini] Retrying ${operationName} in ${delay}ms`);

        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new Error(`[Gemini] ${operationName} failed after retries`);
  }
}

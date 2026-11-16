import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FunctionDeclaration } from '@google/genai';

import { GeminiProvider } from './gemini.provider.js';

const request = {
  systemPrompt: 'You are a support assistant.',
  userPrompt: 'Check transaction status.',
};

const tools: FunctionDeclaration[] = [
  {
    name: 'get_transaction',
    description: 'Get transaction status',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        transactionId: {
          type: 'string',
        },
      },
      required: ['transactionId'],
    },
  },
];

describe('GeminiProvider', () => {
  let provider: GeminiProvider;
  let generateContent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();

    provider = new GeminiProvider('test-api-key', 'test-model');
    generateContent = vi.fn();

    Object.defineProperty(provider, 'client', {
      value: {
        models: {
          generateContent,
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('generateText', () => {
    it('should retry a 503 error and eventually succeed', async () => {
      const error = Object.assign(new Error('Service unavailable'), {
        status: 503,
      });

      generateContent.mockRejectedValueOnce(error).mockResolvedValueOnce({
        text: '{"status":"success"}',
      });

      const result = provider.generateText(request);

    // Attach the promise assertion before advancing timers.
      const assertion = expect(result).resolves.toBe('{"status":"success"}');

      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(2);
    });

    it('should not retry a non-retryable 400 error', async () => {
      const error = Object.assign(new Error('Invalid request'), {
        status: 400,
      });

      generateContent.mockRejectedValueOnce(error);

      await expect(provider.generateText(request)).rejects.toBe(error);

      expect(generateContent).toHaveBeenCalledTimes(1);
    });

    it('should fail after exhausting all retry attempts', async () => {
      const error = Object.assign(new Error('Service unavailable'), {
        status: 503,
      });

      generateContent.mockRejectedValue(error);

      const result = provider.generateText(request);

    // IMPORTANT: Attach rejection handling immediately.
      const assertion = expect(result).rejects.toBe(error);

      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(3);
    });

    it('should use exponential backoff between retry attempts', async () => {
      const error = Object.assign(new Error('Service unavailable'), {
        status: 503,
      });

      generateContent
        .mockRejectedValueOnce(error)
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({
          text: '{"status":"success"}',
        });

      const result = provider.generateText(request);

      const assertion = expect(result).resolves.toBe('{"status":"success"}');

    // Initial request.
      await vi.advanceTimersByTimeAsync(0);
      expect(generateContent).toHaveBeenCalledTimes(1);

    // First retry after 1 second.
      await vi.advanceTimersByTimeAsync(1000);
      expect(generateContent).toHaveBeenCalledTimes(2);

    // Second retry after another 2 seconds.
      await vi.advanceTimersByTimeAsync(1999);
      expect(generateContent).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      expect(generateContent).toHaveBeenCalledTimes(3);

      await assertion;
    });
  });

  describe('generateWithTools', () => {
    it('should retry a 503 error and eventually succeed', async () => {
      const error = Object.assign(new Error('Service unavailable'), {
        status: 503,
      });

      const response = {
        text: undefined,
        functionCalls: [
          {
            name: 'get_transaction',
            args: { transactionId: '123456' },
          },
        ],
      };

      generateContent
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce(response);

      const result = provider.generateWithTools(request, tools);

      const assertion = expect(result).resolves.toEqual({
        text: undefined,
        functionCalls: [
          {
            name: 'get_transaction',
            args: { transactionId: '123456' },
          },
        ],
      });

      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(2);
    });

    it('should not retry a non-retryable 400 error', async () => {
      const error = Object.assign(new Error('Invalid request'), {
        status: 400,
      });

      generateContent.mockRejectedValueOnce(error);

      await expect(provider.generateWithTools(request, tools)).rejects.toBe(
        error,
      );

      expect(generateContent).toHaveBeenCalledTimes(1);
    });

    it('should fail after exhausting all retry attempts', async () => {
      const error = Object.assign(new Error('Service unavailable'), {
        status: 503,
      });

      generateContent.mockRejectedValue(error);

      const result = provider.generateWithTools(request, tools);

      const assertion = expect(result).rejects.toBe(error);

      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(3);
    });
  });
});

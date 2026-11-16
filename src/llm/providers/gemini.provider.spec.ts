import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FunctionDeclaration } from '@google/genai';

import { GeminiProvider } from './gemini.provider.js';

describe('GeminiProvider', () => {
  let provider: GeminiProvider;
  let generateContent: ReturnType<typeof vi.fn>;
  let createChat: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;

  const request = {
    systemPrompt: 'You are a support assistant.',
    userPrompt: 'Check transaction status.',
  };

  const tools: FunctionDeclaration[] = [
    {
      name: 'get_transaction',
      description: 'Get transaction details',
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

  beforeEach(() => {
    vi.useFakeTimers();

    provider = new GeminiProvider('test-api-key', 'test-model');
    generateContent = vi.fn();
    sendMessage = vi.fn();
    createChat = vi.fn().mockReturnValue({ sendMessage });

    Object.defineProperty(provider, 'client', {
      value: {
        models: {
          generateContent,
        },
        chats: {
          create: createChat,
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('generateText', () => {
    it('should retry on 503 and succeed', async () => {
      generateContent
        .mockRejectedValueOnce({
          status: 503,
          message: 'Service unavailable',
        })
        .mockResolvedValueOnce({ text: '{"result":"success"}' });

      const result = provider.generateText(request);
      const assertion = expect(result).resolves.toBe('{"result":"success"}');

      await vi.advanceTimersByTimeAsync(1000);

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(2);
    });

    it('should not retry on 400', async () => {
      generateContent.mockRejectedValue({
        status: 400,
        message: 'Invalid request',
      });

      const result = provider.generateText(request);
      const assertion = expect(result).rejects.toThrow();

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(1);
    });

    it('should throw after exhausting all retry attempts', async () => {
      generateContent.mockRejectedValue({
        status: 503,
        message: 'Service unavailable',
      });

      const result = provider.generateText(request);
      const assertion = expect(result).rejects.toThrow();

      await vi.advanceTimersByTimeAsync(3000);

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(3);
    });

    it('should use exponential backoff between retry attempts', async () => {
      generateContent
        .mockRejectedValueOnce({ status: 503, message: 'Unavailable' })
        .mockRejectedValueOnce({ status: 503, message: 'Unavailable' })
        .mockResolvedValueOnce({ text: '{"result":"success"}' });

      const result = provider.generateText(request);
      const assertion = expect(result).resolves.toBe('{"result":"success"}');

      await vi.advanceTimersByTimeAsync(999);
      expect(generateContent).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(generateContent).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1999);
      expect(generateContent).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(3);
    });
  });

  describe('generateWithTools', () => {
    it('should retry on 503 and succeed', async () => {
      generateContent
        .mockRejectedValueOnce({
          status: 503,
          message: 'Service unavailable',
        })
        .mockResolvedValueOnce({
          functionCalls: [
            {
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
          ],
        });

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

      await vi.advanceTimersByTimeAsync(1000);

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(2);
    });

    it('should not retry on 400', async () => {
      generateContent.mockRejectedValue({
        status: 400,
        message: 'Invalid request',
      });

      const result = provider.generateWithTools(request, tools);
      const assertion = expect(result).rejects.toThrow();

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(1);
    });

    it('should throw after exhausting all retry attempts', async () => {
      generateContent.mockRejectedValue({
        status: 503,
        message: 'Service unavailable',
      });

      const result = provider.generateWithTools(request, tools);
      const assertion = expect(result).rejects.toThrow();

      await vi.advanceTimersByTimeAsync(3000);

      await assertion;

      expect(generateContent).toHaveBeenCalledTimes(3);
    });
  });

  describe('runToolLoop', () => {
    it('should return the final response when no tool call is requested', async () => {
      sendMessage.mockResolvedValueOnce({
        text: 'Your transaction is pending.',
      });

      const executeTool = vi.fn();

      const result = await provider.runToolLoop(request, tools, executeTool);

      expect(result).toBe('Your transaction is pending.');
      expect(executeTool).not.toHaveBeenCalled();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith({
        message: request.userPrompt,
      });
    });

    it('should create chat with the expected configuration', async () => {
      sendMessage.mockResolvedValueOnce({
        text: 'Your transaction is pending.',
      });

      const executeTool = vi.fn();

      await provider.runToolLoop(request, tools, executeTool);

      expect(createChat).toHaveBeenCalledTimes(1);

      expect(createChat).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'test-model',
          config: expect.objectContaining({
            systemInstruction: request.systemPrompt,
            tools: [
              {
                functionDeclarations: tools,
              },
            ],
          }),
        }),
      );
    });

    it('should execute a tool and return the final response', async () => {
      sendMessage
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-1',
              name: 'get_transaction',
              args: {
                transactionId: '123456',
              },
            },
          ],
        })
        .mockResolvedValueOnce({
          text: 'Your transaction is pending.',
        });

      const executeTool = vi.fn().mockResolvedValue({
        status: 'pending',
      });

      const result = await provider.runToolLoop(request, tools, executeTool);

      expect(result).toBe('Your transaction is pending.');

      expect(executeTool).toHaveBeenCalledTimes(1);
      expect(executeTool).toHaveBeenCalledWith('get_transaction', {
        transactionId: '123456',
      });

      expect(sendMessage).toHaveBeenCalledTimes(2);

      expect(sendMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          message: expect.arrayContaining([
            expect.objectContaining({
              id: 'call-1',
              functionResponse: expect.objectContaining({
                name: 'get_transaction',
                response: {
                  status: 'pending',
                },
              }),
            }),
          ]),
        }),
      );
    });

    it('should execute multiple tools from one response', async () => {
      sendMessage
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-1',
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
            {
              id: 'call-2',
              name: 'get_transaction',
              args: { transactionId: '789012' },
            },
          ],
        })
        .mockResolvedValueOnce({
          text: 'Both transactions were found.',
        });

      const executeTool = vi
        .fn()
        .mockResolvedValueOnce({ status: 'pending' })
        .mockResolvedValueOnce({ status: 'completed' });

      const result = await provider.runToolLoop(request, tools, executeTool);

      expect(result).toBe('Both transactions were found.');

      expect(executeTool).toHaveBeenCalledTimes(2);

      expect(executeTool).toHaveBeenNthCalledWith(1, 'get_transaction', {
        transactionId: '123456',
      });

      expect(executeTool).toHaveBeenNthCalledWith(2, 'get_transaction', {
        transactionId: '789012',
      });

      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it('should support multiple tool-call iterations', async () => {
      sendMessage
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-1',
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
          ],
        })
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-2',
              name: 'get_transaction',
              args: { transactionId: '789012' },
            },
          ],
        })
        .mockResolvedValueOnce({
          text: 'Both transactions have been checked.',
        });

      const executeTool = vi.fn().mockResolvedValue({
        status: 'pending',
      });

      const result = await provider.runToolLoop(request, tools, executeTool, 3);

      expect(result).toBe('Both transactions have been checked.');

      expect(executeTool).toHaveBeenCalledTimes(2);
      expect(sendMessage).toHaveBeenCalledTimes(3);
    });

    it('should throw when a function call has no name', async () => {
      sendMessage.mockResolvedValueOnce({
        functionCalls: [
          {
            args: { transactionId: '123456' },
          },
        ],
      });

      const executeTool = vi.fn();

      await expect(
        provider.runToolLoop(request, tools, executeTool),
      ).rejects.toThrow('Function call is missing a name');

      expect(executeTool).not.toHaveBeenCalled();
    });

    it('should use empty arguments when a function call has no arguments', async () => {
      sendMessage
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-1',
              name: 'get_transaction',
            },
          ],
        })
        .mockResolvedValueOnce({
          text: 'Transaction lookup completed.',
        });

      const executeTool = vi.fn().mockResolvedValue({
        status: 'not_found',
      });

      const result = await provider.runToolLoop(request, tools, executeTool);

      expect(result).toBe('Transaction lookup completed.');

      expect(executeTool).toHaveBeenCalledTimes(1);
      expect(executeTool).toHaveBeenCalledWith('get_transaction', {});
    });

    it('should throw when maximum iterations are reached', async () => {
      sendMessage
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-1',
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
          ],
        })
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-2',
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
          ],
        })
        .mockResolvedValueOnce({
          functionCalls: [
            {
              id: 'call-3',
              name: 'get_transaction',
              args: { transactionId: '123456' },
            },
          ],
        });

      const executeTool = vi.fn().mockResolvedValue({
        status: 'pending',
      });

      await expect(
        provider.runToolLoop(request, tools, executeTool, 2),
      ).rejects.toThrow();

      expect(executeTool).toHaveBeenCalledTimes(2);
      expect(sendMessage).toHaveBeenCalledTimes(3);
    });

    it('should throw when the final response is empty', async () => {
      sendMessage.mockResolvedValueOnce({
        text: '',
      });

      const executeTool = vi.fn();

      await expect(
        provider.runToolLoop(request, tools, executeTool),
      ).rejects.toThrow();

      expect(executeTool).not.toHaveBeenCalled();
    });

    it('should throw when the response has no text or function calls', async () => {
      sendMessage.mockResolvedValueOnce({});

      const executeTool = vi.fn();

      await expect(
        provider.runToolLoop(request, tools, executeTool),
      ).rejects.toThrow();

      expect(executeTool).not.toHaveBeenCalled();
    });

    it('should propagate tool execution errors without retrying the tool', async () => {
      sendMessage.mockResolvedValueOnce({
        functionCalls: [
          {
            id: 'call-1',
            name: 'get_transaction',
            args: { transactionId: '123456' },
          },
        ],
      });

      const executeTool = vi
        .fn()
        .mockRejectedValue(new Error('Transaction service unavailable'));

      await expect(
        provider.runToolLoop(request, tools, executeTool),
      ).rejects.toThrow('Transaction service unavailable');

      expect(executeTool).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });
});

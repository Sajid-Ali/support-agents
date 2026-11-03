import type { FunctionDeclaration } from '@google/genai';

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  responseSchema?: Record<string, unknown>;
}

export interface LlmFunctionCall {
  name: string;
  args: unknown;
}

export interface LlmToolResponse {
  text?: string;
  functionCalls: LlmFunctionCall[];
}

export type LlmToolExecutor = (
  toolName: string,
  args: unknown,
) => Promise<unknown>;

export interface LlmProvider {
  readonly providerName: string;

  generateText(request: LlmRequest): Promise<string>;

  generateWithTools?(
    request: LlmRequest,
    tools: FunctionDeclaration[],
  ): Promise<LlmToolResponse>;

  runToolLoop?(
    request: LlmRequest,
    tools: FunctionDeclaration[],
    executeTool: LlmToolExecutor,
    maxIterations?: number,
  ): Promise<string>;
}

export const LLM_PROVIDER = 'LLM_PROVIDER';

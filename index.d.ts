export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: { type: 'object'; [keyword: string]: JsonValue };
}

export interface ToolContext {
  signal?: AbortSignal;
  callId: string;
}

export interface AgentTool<Args extends object = object> extends ToolDefinition {
  execute(args: Args, context: ToolContext): JsonValue | void | Promise<JsonValue | void>;
}

export type ToolResult =
  | { callId: string; ok: true; value: JsonValue }
  | { callId: string; ok: false; error: {
      code: 'UNKNOWN_TOOL' | 'INVALID_ARGUMENTS' | 'TOOL_FAILED';
      message: string;
    } };

export interface ProviderInput {
  state: JsonValue;
  prompt?: string;
  results?: ToolResult[];
  instructions: string;
  tools: ToolDefinition[];
  signal?: AbortSignal;
}

export type ProviderResponse =
  | { status: 'incomplete' }
  | {
      status: 'completed';
      state: JsonValue;
      messages: { text: string; phase?: 'commentary' | 'final_answer' | null }[];
      calls: { id: string; name: string; args: unknown }[];
    };

export type AgentProvider = (input: ProviderInput) => ProviderResponse | Promise<ProviderResponse>;

export type AgentRunErrorCode =
  | 'MAX_STEPS'
  | 'ABORTED'
  | 'SESSION_BUSY'
  | 'PROVIDER_ERROR'
  | 'INCOMPLETE_RESPONSE';

export class AgentRunError extends Error {
  readonly code: AgentRunErrorCode;
  constructor(code: AgentRunErrorCode, message: string, options?: { cause?: unknown });
}

export type StepData = { step: number } & (
  | { status: 'commentary'; text: string }
  | { status: 'executing_tool'; tool: string; callId: string }
  | { status: 'observation'; tool: string; result: ToolResult }
  | { status: 'done'; finalAnswer: string }
  | { status: 'error'; error: AgentRunError }
);

export interface AgentOptions {
  provider: AgentProvider;
  tools: readonly AgentTool[];
  instructions: string;
  maxSteps?: number;
  initialState?: JsonValue;
}

export interface RunOptions {
  onStep?: (step: StepData) => void;
  signal?: AbortSignal;
}

export class ReActAgent {
  constructor(options: AgentOptions);
  getState(): JsonValue;
  reset(): void;
  run(prompt: string, options?: RunOptions): Promise<string>;
}

export function createTool<Args extends object>(definition: AgentTool<Args>): AgentTool<Args>;

export function createResponsesProvider(options: {
  apiKey: string;
  model: string;
  baseURL?: string;
}): AgentProvider;

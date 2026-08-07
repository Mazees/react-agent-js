/**
 * Defines a tool that the ReActAgent can execute.
 */
export interface AgentTool {
  name: string;
  description: string;
  execute: (query: string) => Promise<any> | any;
}

/**
 * Step callback data structure.
 */
export interface StepData {
  status: 'thinking' | 'decision' | 'executing_tool' | 'observation' | 'done' | 'intermediate_answer';
  step?: number;
  decision?: {
    thought: string;
    action: { tool: string; query: string } | null;
    answer: string | null;
  };
  tool?: string;
  query?: string;
  result?: string;
  answer?: string;
  finalAnswer?: string;
}

/**
 * A pure, lightweight Reason-Action-Observation (ReAct) loop agentic AI core.
 */
export class ReActAgent {
  /**
   * @param llmProvider - An async function taking an array of messages and returning a JSON string.
   * @param tools - An array of tools created using createTool().
   * @param systemPrompt - The base system prompt that defines the persona and output format.
   * @param initialHistory - Optional array of previous messages to resume a conversation.
   */
  constructor(
    llmProvider: (messages: any[]) => Promise<string>,
    tools: AgentTool[],
    systemPrompt: string,
    initialHistory?: any[]
  );

  /**
   * Retrieves the current chat history, which can be saved to a database.
   */
  getHistory(): any[];

  /**
   * Clears the current chat history.
   */
  clearHistory(): void;

  /**
   * Main function to execute the ReAct loop.
   * @param userPrompt - The user's input.
   * @param onStep - Optional callback to observe the thinking process in real-time.
   * @returns The agent's final answer.
   */
  run(userPrompt: string, onStep?: (stepData: StepData) => void): Promise<string>;
}

/**
 * Helper function to easily create a tool.
 */
export function createTool(name: string, description: string, execute: (query: string) => Promise<any> | any): AgentTool;

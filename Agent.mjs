/**
 * Core Agentic (ReAct) Loop
 * 
 * This module is a pure extraction of the MARK agentic core, decoupled from
 * Electron, React, and UI dependencies. This code is perfect for teaching
 * purposes or for integrating into other applications/frameworks (like Telegram bots, CLI, web servers).
 * 
 * Main Concept: ReAct (Reasoning and Acting)
 * The agent will continuously loop (think -> use tool -> observe result)
 * until it determines it has a final answer to return to the user.
 */

/**
 * Helper function to easily create a tool.
 */
export function createTool(name, description, execute) {
  return { name, description, execute };
}

export class ReActAgent {
  /**
   * @param {Function} llmProvider - An async function that takes an array of messages and returns a JSON string from the LLM.
   * @param {Array} tools - An array of tools created using createTool().
   * @param {String} systemPrompt - The base system prompt that defines the persona and output format.
   * @param {Array} initialHistory - Optional array of previous messages (e.g., from a database) to resume a conversation.
   */
  constructor(llmProvider, tools, systemPrompt, initialHistory = []) {
    this.llmProvider = llmProvider;
    this.tools = {};
    for (const t of tools) {
      this.tools[t.name] = t;
    }
    this.systemPrompt = systemPrompt;
    this.chatHistory = initialHistory;
  }

  /**
   * Retrieves the current chat history, which can be saved to a database.
   * @returns {Array} Array of message objects
   */
  getHistory() {
    return this.chatHistory;
  }

  /**
   * Clears the current chat history.
   */
  clearHistory() {
    this.chatHistory = [];
  }

  /**
   * Helper to convert the tools object into a text description for the LLM.
   */
  _getToolsDescription() {
    return Object.entries(this.tools)
      .map(([toolName, toolDef]) => `- ${toolName}: ${toolDef.description}`)
      .join('\n');
  }

  /**
   * Appends a message to the chat history.
   */
  addMessage(role, content) {
    this.chatHistory.push({ role, content });
  }

  /**
   * Main function to execute the ReAct loop
   * @param {String} userPrompt - The user's input
   * @param {Function} onStep - Optional callback to observe the thinking process/hologram in the UI
   * @returns {String} The agent's final answer
   */
  async run(userPrompt, onStep = () => {}) {
    // 1. Add user input to history
    this.addMessage('user', userPrompt);

    // 2. Prepare the dynamic system prompt (including the tools list)
    const dynamicSystemPrompt = `
${this.systemPrompt}

# AVAILABLE TOOLS:
${this._getToolsDescription()}

# THINKING PATTERN (STRICT JSON FORMAT):
You are in a continuous loop. Every time you respond, you MUST output valid JSON using this exact schema:
{
  "thought": "Detailed explanation of what you are thinking and planning",
  "action": {
    "tool": "tool-name-to-use",
    "query": "parameter-or-input-for-the-tool"
  },
  "answer": "Final answer for the user (set to null if you still need to use a tool)"
}

RULES:
1. "thought" is for your internal reasoning.
2. "action" is for calling a tool (set to null if done).
3. "answer" is for what the user will see in the UI.
4. You CAN populate both "action" and "answer" at the same time! If you do, the user will see your intermediate answer while the tool runs.
5. If you have fully completed the task, leave "action" as null and provide your final "answer".
6. CRITICAL: Your response MUST start exactly with "{" and end exactly with "}". Do NOT include markdown code blocks, conversational padding, or any text outside the JSON object!
`;

    // 3. Clone message history to send to LLM (injecting system prompt at the top)
    const loopMessages = [
      { role: 'system', content: dynamicSystemPrompt },
      ...this.chatHistory
    ];

    let isDone = false;
    let finalAnswer = "Sorry, an error occurred.";
    let stepCount = 0;

    // ==========================================
    // THE CORE AGENTIC LOOP (ReAct)
    // ==========================================
    while (!isDone) {
      stepCount++;
      onStep({ status: 'thinking', step: stepCount });

      try {
        // A. CALL THE LLM (THINK)
        let rawResponse = await this.llmProvider(loopMessages);
        
        // Extract JSON string from the response using boundaries (resilience against conversational padding)
        let jsonString = rawResponse;
        const firstBrace = jsonString.indexOf('{');
        const lastBrace = jsonString.lastIndexOf('}');
        
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace >= firstBrace) {
          jsonString = jsonString.substring(firstBrace, lastBrace + 1);
        }

        // Attempt to parse JSON from the LLM output
        let decision;
        try {
          decision = JSON.parse(jsonString);
        } catch (e) {
          // If JSON parsing fails, prompt the LLM to fix its formatting in the next iteration
          loopMessages.push({ role: 'assistant', content: rawResponse });
          loopMessages.push({ role: 'user', content: `[ERROR] Your output is not valid JSON. Remember, you MUST start exactly with { and end exactly with }, responding with the strict JSON structure { thought, action, answer }. Do not add any other text.` });
          continue; 
        }

        onStep({ status: 'decision', decision });

        // B. EVALUATE LLM DECISION
        
        // Condition 1: LLM decides to ANSWER (Task complete)
        if (decision.answer && !decision.action) {
          isDone = true;
          finalAnswer = decision.answer;
          
          // Save this answer to the actual history so it's remembered in the next conversation
          this.addMessage('assistant', finalAnswer);
          break; // EXIT LOOP
        }

        // Condition 1.5: LLM gives an INTERMEDIATE ANSWER while still taking an ACTION
        if (decision.answer && decision.action) {
          onStep({ status: 'intermediate_answer', answer: decision.answer });
          // Note: We don't save intermediate answers to full chat history to avoid clutter,
          // but we will pass it to the observation loop below.
        }

        // Condition 2: LLM decides to USE A TOOL (Action)
        if (decision.action && decision.action.tool) {
          const { tool, query } = decision.action;
          onStep({ status: 'executing_tool', tool, query });

          let resultString = '';

          // Check if the requested tool exists in the tools list
          if (this.tools[tool]) {
            try {
              // C. EXECUTE TOOL (ACT)
              const toolResult = await this.tools[tool].execute(query);
              resultString = typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult);
            } catch (err) {
              resultString = `[ERROR] Tool execution failed: ${err.message}`;
            }
          } else {
            resultString = `[ERROR] Tool "${tool}" not found. Use a tool from the available list.`;
          }

          // D. FEED OBSERVATION BACK TO LLM (OBSERVATION)
          // The LLM must remember what it did and what the result was
          const assistantMemory = { thought: decision.thought, action: decision.action };
          if (decision.answer) assistantMemory.answer = decision.answer;
          
          loopMessages.push(
            { role: 'assistant', content: JSON.stringify(assistantMemory) },
            { role: 'user', content: `[OBSERVATION] Result from tool "${tool}":\n${resultString}` }
          );

          onStep({ status: 'observation', result: resultString });
          
          // Loop continues... The LLM will read this OBSERVATION in the next iteration.
          continue; 
        }

        // Condition 3: LLM did not output an action or an answer (Hallucination/Empty)
        loopMessages.push({ role: 'assistant', content: rawResponse });
        loopMessages.push({ role: 'user', content: `[SYSTEM] You did not provide an 'action' or an 'answer'. Please decide on the next step.` });

      } catch (error) {
        console.error("Agent Loop Error:", error);
        isDone = true;
        finalAnswer = `[FATAL ERROR] Agent stopped due to: ${error.message}`;
      }
    }

    onStep({ status: 'done', finalAnswer });
    return finalAnswer;
  }
}

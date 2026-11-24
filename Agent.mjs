import Ajv from 'ajv';

export { createResponsesProvider } from './ResponsesProvider.mjs';

export class AgentRunError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'AgentRunError';
    this.code = code;
  }
}

export function createTool({ name, description, inputSchema, execute }) {
  return { name, description, inputSchema, execute };
}

function copyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function observe(onStep, event) {
  try {
    // Observers can report progress without controlling or delaying the run.
    Promise.resolve(onStep?.(event)).catch(() => {});
  } catch {
    // A failed observer does not interrupt an in-flight tool batch.
  }
}

function toolError(callId, code, message) {
  return { callId, ok: false, error: { code, message } };
}

async function executeTool(tool, call, signal) {
  if (!tool) {
    return toolError(call.id, 'UNKNOWN_TOOL', `Tool "${call.name}" is not registered.`);
  }

  const args = call.args;
  if (!args || typeof args !== 'object' || Array.isArray(args) || !tool.validate(args)) {
    return toolError(call.id, 'INVALID_ARGUMENTS', `Invalid arguments for "${call.name}".`);
  }

  try {
    const result = await tool.execute(args, { signal, callId: call.id });
    return { callId: call.id, ok: true, value: copyJson(result ?? null) };
  } catch {
    return toolError(call.id, 'TOOL_FAILED', `Tool "${call.name}" failed or returned a non-JSON result.`);
  }
}

export class ReActAgent {
  #provider;
  #tools = new Map();
  #definitions;
  #instructions;
  #maxSteps;
  #state;
  #busy = false;

  constructor({ provider, tools, instructions, maxSteps = 10, initialState = null }) {
    if (typeof provider !== 'function' || !Array.isArray(tools) || typeof instructions !== 'string') {
      throw new TypeError('Expected a provider function, a tools array, and instructions.');
    }
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) {
      throw new RangeError('maxSteps must be a positive safe integer.');
    }

    const ajv = new Ajv({ ownProperties: true });
    this.#definitions = tools.map(({ name, description, inputSchema, execute }) => {
      if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
        throw new TypeError('Tool names must use 1–64 letters, digits, underscores, or hyphens.');
      }
      if (this.#tools.has(name)) throw new TypeError(`Duplicate tool: "${name}".`);
      if (typeof description !== 'string' || typeof execute !== 'function' || inputSchema?.type !== 'object') {
        throw new TypeError(`Tool "${name}" requires a description, an object input schema, and a handler.`);
      }
      const schema = copyJson(inputSchema);
      const validate = ajv.compile(schema);
      this.#tools.set(name, { execute, validate });
      return { name, description, inputSchema: schema };
    });

    this.#provider = provider;
    this.#instructions = instructions;
    this.#maxSteps = maxSteps;
    this.#state = copyJson(initialState);
  }

  getState() {
    return copyJson(this.#state);
  }

  reset() {
    if (this.#busy) throw new AgentRunError('SESSION_BUSY', 'This session already has an active run.');
    this.#state = null;
  }

  async run(prompt, { onStep, signal } = {}) {
    if (typeof prompt !== 'string') throw new TypeError('prompt must be a string.');
    if (this.#busy) {
      const error = new AgentRunError('SESSION_BUSY', 'This session already has an active run.');
      observe(onStep, { status: 'error', step: 0, error });
      throw error;
    }

    this.#busy = true;
    let step = 0;
    const emit = (event) => observe(onStep, { ...event, step });

    try {
      let state = this.getState();
      let input = { prompt };
      const callIds = new Set();

      while (step < this.#maxSteps) {
        signal?.throwIfAborted();
        step++;
        const response = await this.#provider({
          state, ...input, instructions: this.#instructions, tools: copyJson(this.#definitions), signal
        });
        signal?.throwIfAborted();

        if (response.status === 'incomplete') {
          throw new AgentRunError('INCOMPLETE_RESPONSE', 'The model response was incomplete.');
        }

        if (response.status !== 'completed' || !Array.isArray(response.messages) || !Array.isArray(response.calls)) {
          throw new AgentRunError('PROVIDER_ERROR', 'The provider returned an invalid model step.');
        }

        const { messages, calls } = response;
        state = response.state;
        const final = [];
        let hasCommentary = false;
        for (const { text, phase } of messages) {
          if (!text.trim()) continue;
          if (phase === 'commentary' || (!phase && calls.length > 0)) {
            hasCommentary = true;
            emit({ status: 'commentary', text });
          } else if (calls.length === 0) {
            final.push(text);
          }
        }

        signal?.throwIfAborted();
        if (final.length > 0) {
          const finalAnswer = final.join('\n');
          this.#state = copyJson(state);
          emit({ status: 'done', finalAnswer });
          return finalAnswer;
        }
        if (calls.length === 0 && !hasCommentary) {
          throw new AgentRunError('INCOMPLETE_RESPONSE', 'The model response contained no answer or tool calls.');
        }
        if (step === this.#maxSteps) break;

        for (const call of calls) {
          if (typeof call?.id !== 'string' || !call.id || typeof call.name !== 'string' || !call.name || callIds.has(call.id)) {
            throw new AgentRunError('PROVIDER_ERROR', 'The provider returned an invalid or duplicate tool call.');
          }
          callIds.add(call.id);
        }

        const results = [];
        for (const call of calls) {
          signal?.throwIfAborted();
          emit({ status: 'executing_tool', tool: call.name, callId: call.id });
          signal?.throwIfAborted();
          const result = await executeTool(this.#tools.get(call.name), call, signal);
          signal?.throwIfAborted();
          results.push(result);
          emit({ status: 'observation', tool: call.name, result: copyJson(result) });
        }
        input = { results };
      }

      throw new AgentRunError('MAX_STEPS', `The run reached its limit of ${this.#maxSteps} model steps.`);
    } catch (cause) {
      let error = cause;
      if (signal?.aborted) {
        error = new AgentRunError('ABORTED', 'The run was aborted.', { cause: signal.reason });
      } else if (!(cause instanceof AgentRunError)) {
        error = new AgentRunError('PROVIDER_ERROR', 'The provider request failed.', { cause });
      }
      emit({ status: 'error', error });
      throw error;
    } finally {
      this.#busy = false;
    }
  }
}

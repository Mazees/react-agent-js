# react-agent-js

A ReAct loop for Node.js with native Responses API tool calls. Define tools and a provider once, then use the same loop in a bot, CLI, or backend.

Requires Node.js 22 or later.

```sh
npm install react-agent-js
```

From the repository, run `npm install` and `npm run demo` to see a commentary message, a tool call, and a final answer offline. The weather data in the demo is simulated.

## Run an agent

```js
import { ReActAgent, createResponsesProvider, createTool } from 'react-agent-js';

const getWeather = createTool({
  name: 'get_weather',
  description: 'Get demo weather for a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
    additionalProperties: false,
  },
  execute({ city }) {
    return { city, temperatureC: 32, conditions: 'sunny' };
  },
});

const provider = createResponsesProvider({
  apiKey: process.env.OPENAI_API_KEY,
  model: process.env.OPENAI_MODEL,
});

const agent = new ReActAgent({
  provider,
  tools: [getWeather],
  instructions: 'Use get_weather to answer weather questions. The tool returns demo weather.',
  maxSteps: 10,
});

const answer = await agent.run("What's the weather in Jakarta?", {
  signal: AbortSignal.timeout(60_000),
  onStep(event) {
    if (event.status === 'commentary') console.log(event.text);
    if (event.status === 'executing_tool') console.log(`Calling ${event.tool}…`);
  },
});

console.log(answer);
```

For Grok, use the same adapter with your xAI base URL, API key, and model ID.

```js
const provider = createResponsesProvider({
  baseURL: 'https://api.x.ai/v1',
  apiKey: process.env.XAI_API_KEY,
  model: process.env.XAI_MODEL,
});
```

You can also set `AGENT_API_KEY`, `AGENT_MODEL`, and optionally `AGENT_BASE_URL` to run the repository demo against either endpoint. Tests use local HTTP fixtures for both providers. Live verification requires credentials for each endpoint.

## Run events and errors

`onStep` receives complete events with a 1-based model step. A run rejected before the first model call reports step zero.

| Status | Fields |
| --- | --- |
| `commentary` | `text`, delivered before tool execution when a step contains both |
| `executing_tool` | `tool` and `callId` |
| `observation` | `tool` and `result`, correlated by `result.callId` |
| `done` | `finalAnswer`, also returned by `run()` |
| `error` | `error`, also rejected by `run()` |

Providers can label intermediate text with `phase: 'commentary'`. Unphased text accompanying a tool call is also shown as commentary. A provider can request several tools in one step. The runtime executes them in order and sends their results together. Tool schemas use JSON Schema draft-07 with Ajv. Together with local validation, keep schemas compatible with the model endpoint. Handler results should be JSON-compatible. A handler returning nothing produces `null`.

`AgentRunError.code` can be `MAX_STEPS`, `ABORTED`, `SESSION_BUSY`, `INCOMPLETE_RESPONSE`, or `PROVIDER_ERROR`. Unknown tools, invalid arguments, and handler failures produce tool results the model can respond to. Observer return values and errors are ignored. Cancellation is cooperative. Pass the handler's `signal` to any cancellable I/O. A handler that ignores abort can keep its run pending until the handler settles.

## Session state and migration from 1.x

Use one instance per conversation. `getState()` returns a JSON snapshot of the last successful run. Pass it as `initialState` to a new agent using the same provider, model, and tool definitions. `reset()` clears the local snapshot while the session is idle. The Responses adapter uses `store: false` and sends the local transcript on each request. Keep snapshots private because they can contain prompts and tool results. A failed or aborted run leaves the saved snapshot at the previous successful turn. Tool side effects can already have happened, so use idempotent handlers where your application may retry.

- Replace the positional constructor with `new ReActAgent({ provider, tools, instructions })`.
- Replace string `query` handlers with object arguments and an `inputSchema`.
- Replace `run(prompt, callback)` with `run(prompt, { onStep: callback })`. Read intermediate text from the `commentary` event.
- Replace `getHistory()` and `clearHistory()` with `getState()` and `reset()`. Archived 1.x histories remain readable by 1.x. Start a fresh v2 session to create a native snapshot.
- Replace the provider that returned JSON in assistant text with `createResponsesProvider`, or implement `AgentProvider` for a custom provider. The provider receives an initial `prompt` or subsequent `results`, and returns its next serializable `state` with normalized `messages` and `calls`.

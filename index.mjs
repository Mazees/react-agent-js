import { ReActAgent, createResponsesProvider, createTool } from './Agent.mjs';

const weather = createTool({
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

function mockProvider({ prompt, results }) {
  if (prompt !== undefined) {
    return {
      status: 'completed',
      state: null,
      messages: [{ phase: 'commentary', text: "I'll check Jakarta's weather." }],
      calls: [{ id: 'weather-1', name: weather.name, args: { city: 'Jakarta' } }],
    };
  }

  const [result] = results;
  const { city, temperatureC, conditions } = result.value;
  return {
    status: 'completed',
    state: null,
    messages: [{ phase: 'final_answer', text: `It's ${conditions} in ${city}, ${temperatureC}°C.` }],
    calls: [],
  };
}

const agent = new ReActAgent({
  provider: process.env.AGENT_MODEL
    ? createResponsesProvider({
      baseURL: process.env.AGENT_BASE_URL,
      apiKey: process.env.AGENT_API_KEY,
      model: process.env.AGENT_MODEL,
    })
    : mockProvider,
  tools: [weather],
  instructions: 'Use get_weather to answer weather questions. The tool returns demo weather.',
});

const answer = await agent.run("What's the weather in Jakarta?", {
  onStep(event) {
    if (event.status === 'commentary') console.log(event.text);
    if (event.status === 'executing_tool') console.log(`Calling ${event.tool}…`);
  },
});
console.log(answer);

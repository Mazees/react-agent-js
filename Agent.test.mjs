import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { AgentRunError, ReActAgent, createResponsesProvider, createTool } from './Agent.mjs';

const schema = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
  additionalProperties: false,
};
const weather = (execute) => createTool({
  name: 'get_weather', description: 'Get weather.', inputSchema: schema, execute,
});
const prompt = 'Weather in Jakarta?';
const args = { city: 'Jakarta' };
const call = (id, input = args) => ({ id, name: 'get_weather', args: input });
const completed = ({ messages = [], calls = [], state = null } = {}) => ({
  status: 'completed', messages, calls, state,
});
const final = (text = 'Sunny.', state = null) => completed({ messages: [{ text }], state });
const createAgent = (provider, options) => new ReActAgent({ provider, tools: [], instructions: 'Be concise.', ...options });
const rejectsWith = (code) => (error) => error instanceof AgentRunError && error.code === code;

test('returns a direct answer and commits an isolated snapshot', async () => {
  const events = [];
  const agent = createAgent(({ state, prompt: input }) => {
    assert.equal(input, prompt);
    assert.equal(state, null);
    return final('Sunny.', { turns: [input] });
  });

  assert.equal(await agent.run(prompt, { onStep: (event) => events.push(event) }), 'Sunny.');
  assert.deepEqual(events, [{ status: 'done', step: 1, finalAnswer: 'Sunny.' }]);
  const snapshot = agent.getState();
  snapshot.turns.push('mutation');
  assert.deepEqual(agent.getState(), { turns: [prompt] });

  const restored = createAgent(({ state }) => {
    assert.deepEqual(state, { turns: [prompt] });
    state.turns.push('unsaved');
    throw new Error('provider failure');
  }, { initialState: agent.getState() });
  await assert.rejects(restored.run('Follow-up'), rejectsWith('PROVIDER_ERROR'));
  assert.deepEqual(restored.getState(), { turns: [prompt] });
  restored.reset();
  assert.equal(restored.getState(), null);
});

test('rejects duplicate tools and invalid schemas at construction', () => {
  const tool = weather(() => null);
  assert.throws(() => createAgent(final, { tools: [tool, tool] }), /Duplicate tool/);
  const invalid = { ...tool, inputSchema: { ...schema, required: 'city' } };
  assert.throws(() => createAgent(final, { tools: [invalid] }), /schema is invalid/);
});

test('reports bad arguments, unknown tools and handler errors without stopping the batch', async () => {
  const executed = [];
  const agent = createAgent(({ results }) => {
    if (!results) {
      return completed({
        calls: [
          call('bad', { city: 42 }),
          { ...call('unknown'), name: 'missing' },
          call('failed'),
          call('ok'),
        ],
      });
    }
    assert.deepEqual(executed, ['failed', 'ok']);
    assert.deepEqual(results.map((result) => [result.callId, result.ok ? result.value : result.error.code]), [
      ['bad', 'INVALID_ARGUMENTS'], ['unknown', 'UNKNOWN_TOOL'], ['failed', 'TOOL_FAILED'], ['ok', 'sunny'],
    ]);
    assert.ok(!JSON.stringify(results).includes('private data'));
    return final();
  }, {
    tools: [weather((input, { callId }) => {
      assert.deepEqual(input, args);
      executed.push(callId);
      if (callId === 'failed') throw new Error('private data');
      return 'sunny';
    })],
  });
  assert.equal(await agent.run(prompt), 'Sunny.');
});

test('rejects a duplicate call ID before executing any tool in the batch', async () => {
  let executed = false;
  const agent = createAgent(() => completed({ calls: [call('same'), call('same')] }), {
    tools: [weather(() => { executed = true; })],
  });
  await assert.rejects(agent.run(prompt), rejectsWith('PROVIDER_ERROR'));
  assert.equal(executed, false);
});

test('uses another step after commentary-only output and skips tools on the last step', async () => {
  const events = [];
  const agent = createAgent(({ prompt: input, results }) => {
    if (input !== undefined) {
      return completed({ messages: [{ phase: 'commentary', text: 'Taking a look.' }] });
    }
    assert.deepEqual(results, []);
    return completed({ calls: [call('no-budget')] });
  }, {
    maxSteps: 2,
    tools: [weather(() => assert.fail('tool should not execute'))],
  });
  await assert.rejects(agent.run(prompt, { onStep: (event) => events.push(event) }), rejectsWith('MAX_STEPS'));
  assert.deepEqual(events.map(({ status, step }) => [status, step]), [['commentary', 1], ['error', 2]]);
  assert.equal(agent.getState(), null);
});

test('rejects incomplete model responses and unlocks the session', async () => {
  let status = { status: 'incomplete' };
  const agent = createAgent(() => status);
  await assert.rejects(agent.run(prompt), rejectsWith('INCOMPLETE_RESPONSE'));
  status = final();
  assert.equal(await agent.run(prompt), 'Sunny.');
});

test('abort reaches the active tool and prevents the remaining calls in the batch', async () => {
  const controller = new AbortController();
  const executed = [];
  const agent = createAgent(() => completed({ calls: [call('first'), call('second')] }), {
    tools: [weather((input, { signal, callId }) => {
      assert.equal(signal, controller.signal);
      executed.push(callId);
      controller.abort();
      return input;
    })],
  });
  await assert.rejects(agent.run(prompt, { signal: controller.signal }), rejectsWith('ABORTED'));
  assert.deepEqual(executed, ['first']);
  assert.equal(agent.getState(), null);
});

test('abort from the last observation prevents the next model request', async () => {
  const controller = new AbortController();
  let requests = 0;
  const agent = createAgent(() => {
    requests++;
    return completed({ calls: [call('first')] });
  }, { tools: [weather(() => 'sunny')] });

  await assert.rejects(agent.run(prompt, {
    signal: controller.signal,
    onStep(event) {
      if (event.status === 'observation') controller.abort();
    },
  }), rejectsWith('ABORTED'));
  assert.equal(requests, 1);
});

test('rejects overlapping runs and resets only when idle', async () => {
  const answer = Promise.withResolvers();
  const agent = createAgent(() => answer.promise);
  const first = agent.run(prompt);
  await assert.rejects(agent.run('another request'), rejectsWith('SESSION_BUSY'));
  assert.throws(() => agent.reset(), rejectsWith('SESSION_BUSY'));
  answer.resolve(final());
  assert.equal(await first, 'Sunny.');
  agent.reset();
});

function message(id, text, phase) {
  return {
    id, type: 'message', role: 'assistant', status: 'completed',
    ...(phase ? { phase } : {}),
    content: [{ type: 'output_text', text, annotations: [] }],
  };
}

async function fixtureServer(t, responses) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const index = requests.length;
    requests.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    const fixture = responses[index];
    fixture?.onRequest?.();
    response.writeHead(fixture?.statusCode ?? 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(fixture?.body ?? { status: 'failed' }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseURL: `http://127.0.0.1:${server.address().port}/v1/`, requests };
}

for (const [provider, phase] of [['OpenAI', 'commentary'], ['Grok', undefined]]) {
  test(`${provider} Responses HTTP fixture preserves items and correlates two calls`, async (t) => {
    const output = [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque_fixture' },
      message('msg_1', 'Checking the weather.', phase),
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_weather', arguments: JSON.stringify(args), status: 'completed' },
      { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'get_weather', arguments: '{invalid', status: 'completed' },
    ];
    const finalOutput = [message('msg_2', 'Sunny.', phase ? 'final_answer' : undefined)];
    const followupOutput = [message('msg_3', 'Still sunny.')];
    const { baseURL, requests } = await fixtureServer(t, [output, finalOutput, followupOutput].map((items) => ({
      body: { status: 'completed', output: items },
    })));
    const adapter = createResponsesProvider({ apiKey: 'fixture-key', model: 'fixture-model', baseURL });
    const order = [];
    const tools = [weather((input) => {
      order.push('handler');
      assert.deepEqual(input, args);
      return { temperatureC: 32 };
    })];
    const agent = createAgent(adapter, { tools });
    assert.equal(await agent.run(prompt, { onStep: ({ status }) => order.push(status) }), 'Sunny.');
    assert.deepEqual(order, ['commentary', 'executing_tool', 'handler', 'observation', 'executing_tool', 'observation', 'done']);

    const [first, next] = requests;
    assert.equal(first.url, '/v1/responses');
    assert.equal(first.auth, 'Bearer fixture-key');
    assert.deepEqual(first.body, {
      model: 'fixture-model',
      input: [{ role: 'user', content: prompt }],
      instructions: 'Be concise.',
      tools: [{ type: 'function', name: 'get_weather', description: 'Get weather.', parameters: schema, strict: false }],
      store: false,
      include: ['reasoning.encrypted_content'],
    });
    assert.deepEqual(next.body.input.slice(0, 5), [...first.body.input, ...output]);
    const results = next.body.input.slice(5);
    assert.deepEqual(results.map(({ type, call_id }) => [type, call_id]), [
      ['function_call_output', 'call_1'], ['function_call_output', 'call_2'],
    ]);
    assert.deepEqual(JSON.parse(results[0].output), { temperatureC: 32 });
    assert.equal(JSON.parse(results[1].output).error.code, 'INVALID_ARGUMENTS');

    const snapshot = JSON.parse(JSON.stringify(agent.getState()));
    const restored = createAgent(adapter, { tools, initialState: snapshot });
    assert.equal(await restored.run('And now?'), 'Still sunny.');
    assert.deepEqual(requests[2].body.input, [...next.body.input, ...finalOutput, { role: 'user', content: 'And now?' }]);
  });
}

test('Responses adapter maps HTTP errors and incomplete responses', async (t) => {
  const { baseURL } = await fixtureServer(t, [
    { statusCode: 429, body: { error: 'fixture' } },
    { body: { status: 'incomplete', output: [message('msg_1', 'Partial')] } },
  ]);
  const agent = createAgent(createResponsesProvider({ apiKey: 'fixture-key', model: 'fixture-model', baseURL }));
  await assert.rejects(agent.run(prompt), (error) =>
    rejectsWith('PROVIDER_ERROR')(error) && /HTTP 429/.test(error.cause.message));
  await assert.rejects(agent.run(prompt), rejectsWith('INCOMPLETE_RESPONSE'));
  assert.equal(agent.getState(), null);
});

test('Responses adapter propagates abort to an active HTTP request', async (t) => {
  const controller = new AbortController();
  const { baseURL, requests } = await fixtureServer(t, [{
    onRequest: () => controller.abort(),
    body: { status: 'completed', output: [message('msg_1', 'Sunny.')] },
  }]);
  const agent = createAgent(createResponsesProvider({ apiKey: 'fixture-key', model: 'fixture-model', baseURL }));
  await assert.rejects(agent.run(prompt, { signal: controller.signal }), rejectsWith('ABORTED'));
  assert.equal(requests.length, 1);
  assert.equal(agent.getState(), null);
});

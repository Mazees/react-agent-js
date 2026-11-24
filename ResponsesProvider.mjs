function parseArguments(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function createResponsesProvider({ apiKey, model, baseURL = 'https://api.openai.com/v1' }) {
  if (typeof apiKey !== 'string' || !apiKey.trim() || typeof model !== 'string' || !model.trim()) {
    throw new TypeError('A Responses API key and model are required.');
  }
  const endpoint = new URL(baseURL);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/responses';

  return async ({ state, prompt, results = [], instructions, tools, signal }) => {
    if (state !== null && !Array.isArray(state)) {
      throw new TypeError('The Responses adapter expects an array of response items as state.');
    }
    const input = [...(state ?? [])];
    if (prompt !== undefined) input.push({ role: 'user', content: prompt });
    for (const result of results) {
      input.push({
        type: 'function_call_output',
        call_id: result.callId,
        output: JSON.stringify(result.ok ? result.value : { error: result.error }),
      });
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        instructions,
        input,
        tools: tools.map(({ name, description, inputSchema }) => ({
          type: 'function', name, description, parameters: inputSchema, strict: false
        })),
        store: false,
        include: ['reasoning.encrypted_content'],
      }),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Responses API returned HTTP ${response.status}.`);
    }

    const body = await response.json();
    if (body.status === 'incomplete') return { status: 'incomplete' };
    if (body.status !== 'completed' || !Array.isArray(body.output)) {
      throw new Error('Expected a completed Responses API response with output items.');
    }

    const messages = [];
    const calls = [];
    for (const item of body.output) {
      if (item.type !== 'message' && item.type !== 'function_call') continue;
      if (item.status === 'incomplete' || item.status === 'in_progress') return { status: 'incomplete' };
      if (item.type === 'function_call') {
        calls.push({ id: item.call_id, name: item.name, args: parseArguments(item.arguments) });
      } else if (item.role === 'assistant') {
        const text = item.content.map((part) => {
          if (part.type === 'output_text') return part.text;
          if (part.type === 'refusal') return part.refusal;
          return '';
        }).join('');
        messages.push({ text, phase: item.phase ?? null });
      }
    }

    return { state: [...input, ...body.output], status: 'completed', messages, calls };
  };
}

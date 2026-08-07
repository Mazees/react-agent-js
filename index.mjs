/**
 * Agentic Core Usage Example
 * 
 * This file demonstrates how to use the ReActAgent class
 * by injecting an LLM provider and a collection of functions (tools).
 */

import { ReActAgent, createTool } from './Agent.mjs';

// ==========================================
// 1. Define Tools (Agent Capabilities)
// ==========================================
// A collection of independent functions that can do anything (fetch API, read DB, etc.)
const myTools = [
  createTool(
    "get-weather",
    "Get the current weather for a specific location. Query should be the location name (e.g., 'Jakarta').",
    async (location) => {
      console.log(`[Tool Executed] Checking weather for: ${location}...`);
      if (location.toLowerCase().includes('jakarta')) {
        return "The weather in Jakarta today is hot and sunny (32°C).";
      } else if (location.toLowerCase().includes('bandung')) {
        return "The weather in Bandung is cloudy and cool (22°C).";
      } else {
        return `Sorry, weather data for ${location} was not found.`;
      }
    }
  ),

  createTool(
    "calculator",
    "Calculate a math equation. Query should be the mathematical equation (e.g., '15 * 4').",
    async (query) => {
      console.log(`[Tool Executed] Calculating math: ${query}...`);
      try {
        const result = eval(query);
        return `The calculated result is: ${result}`;
      } catch (e) {
        return `Calculation failed. Make sure the format is correct (e.g., 2 + 2 * 10)`;
      }
    }
  )
];

// ==========================================
// 2. Define LLM Provider (Dummy / Real API)
// ==========================================
// This function is responsible for sending the 'messages' array to OpenAI / Gemini / Groq, etc.
// and MUST return a JSON string.
// 
// Since this is just a simulation without a real API key, we create a simple 'mock'
// that simulates the LLM brain to demonstrate the loop progression.
async function mockLlmProvider(messages) {
  const lastMessage = messages[messages.length - 1].content;
  
  // Simulation 1: User asks for Jakarta weather, Agent doesn't know yet (round 1)
  if (lastMessage.includes('How is the weather in Jakarta?')) {
    return JSON.stringify({
      thought: "The user is asking about the weather in Jakarta. I don't know real-time weather, I should use the get-weather tool.",
      action: { tool: "get-weather", query: "Jakarta" },
      answer: null
    });
  }
  
  // Simulation 2: Agent receives the tool result (OBSERVATION) from the previous round (round 2)
  if (lastMessage.includes('OBSERVATION') && lastMessage.includes('hot and sunny')) {
    return JSON.stringify({
      thought: "Got the weather info. The weather in Jakarta is 32°C and sunny. I will tell the user.",
      action: null,
      answer: "Hello! The weather in Jakarta today is quite hot and sunny, around 32°C!"
    });
  }

  // Fallback
  return JSON.stringify({
    thought: "I'm not sure how to respond, so I'll just say hello.",
    action: null,
    answer: "Sorry, this is still a simulated LLM version."
  });
}

// ==========================================
// 3. Run the Agent!
// ==========================================
async function main() {
  const systemPrompt = "You are a smart assistant. Answer in a casual tone.";
  
  // Initialize Agent
  const myAgent = new ReActAgent(mockLlmProvider, myTools, systemPrompt);

  const userInput = "How is the weather in Jakarta?";
  console.log(`\n👨 User Input: "${userInput}"`);
  console.log("==========================================");

  // Run the ReAct Loop and monitor step-by-step
  const finalResponse = await myAgent.run(userInput, (stepData) => {
    // This callback is useful for building a "Loading/Hologram UI" in your real app
    if (stepData.status === 'thinking') {
      console.log(`\n[Step ${stepData.step}] 🤖 Thinking...`);
    } else if (stepData.status === 'decision') {
      console.log(`   💡 Thought: ${stepData.decision.thought}`);
    } else if (stepData.status === 'intermediate_answer') {
      console.log(`   💬 Intermediate Answer: ${stepData.answer}`);
    } else if (stepData.status === 'executing_tool') {
      console.log(`   🛠️ Using Tool: ${stepData.tool} (Input: "${stepData.query}")`);
    } else if (stepData.status === 'observation') {
      console.log(`   👁️ Tool Result: ${stepData.result}`);
    }
  });

  console.log("==========================================");
  console.log(`🤖 Final Answer: "${finalResponse}"\n`);
}

main();

import { GoogleGenAI } from "@google/genai";

const REQUEST_TIMEOUT_MS = 20000;
const MAX_ATTEMPTS = 3;

let cachedClient = null;
let cachedApiKey = null;

function getClient() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY is missing in .env");
    err.code = "MISSING_API_KEY";
    throw err;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function isRetryableError(err) {
  const status = err?.status ?? err?.statusCode ?? err?.cause?.status;
  if (status === 429 || (status >= 500 && status < 600)) return true;
  const msg = String(err?.message || "").toLowerCase();
  return (
    err?.name === "AbortError" ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed")
  );
}

function extractOutputText(interaction) {
  if (typeof interaction?.output_text === "string" && interaction.output_text) {
    return interaction.output_text;
  }
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.type === "model_output" && Array.isArray(step.content)) {
      const text = step.content
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("");
      if (text) return text;
    }
  }
  return "";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function callInteraction({
  label,
  systemInstruction,
  input,
  responseFormat,
  thinkingLevel = process.env.THINKING_LEVEL || "minimal",
  temperature,
  maxOutputTokens,
}) {
  const client = getClient();
  const model = (process.env.MODEL || "gemini-3.5-flash-lite").trim();

  let activeThinkingLevel = thinkingLevel;
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    const generationConfig = {
      thinking_level: activeThinkingLevel,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}),
    };

    try {
      const startedAt = Date.now();
      const interaction = await client.interactions.create(
        {
          model,
          system_instruction: systemInstruction,
          input,
          store: false,
          generation_config: generationConfig,
          ...(responseFormat ? { response_format: responseFormat } : {}),
        },
        { signal: controller.signal },
      );

      clearTimeout(timer);

      const elapsedMs = Date.now() - startedAt;
      const usage = interaction?.usage;
      if (usage) {
        console.log(
          `[gemini:${label}] ${elapsedMs}ms in=${usage.total_input_tokens ?? "?"} out=${usage.total_output_tokens ?? "?"} cached=${usage.total_cached_tokens ?? 0}`,
        );
      }

      const text = extractOutputText(interaction);
      if (!text) {
        throw new Error(`Empty response from model (${label})`);
      }

      return { text, usage };
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const msg = String(err?.message || "").toLowerCase();
      if (
        attempt < MAX_ATTEMPTS &&
        activeThinkingLevel === "minimal" &&
        (err?.status === 400 || msg.includes("thinking"))
      ) {
        activeThinkingLevel = "low";
        continue;
      }
      if (attempt < MAX_ATTEMPTS && isRetryableError(err)) {
        const backoffMs = 800 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
        await sleep(backoffMs);
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

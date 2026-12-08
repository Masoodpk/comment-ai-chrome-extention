import { ApiError, GoogleGenAI } from "@google/genai";
import { createHash } from "node:crypto";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { VARIANTS, type GenerateInput } from "./schema";
import { getStore } from "./store";

// Several keys can be listed in GEMINI_API_KEYS (comma separated). When one hits its limit
// it is put on cooldown in the store and the next key is used. Free-tier limits are per
// Google Cloud project, so each key must come from a different project to add quota.
export const geminiKeys = () =>
  (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

const clients = new Map<string, GoogleGenAI>();
const getClient = (apiKey: string) => {
  let client = clients.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      // Only for local testing against a mock server.
      httpOptions: process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : undefined,
    });
    clients.set(apiKey, client);
  }
  return client;
};

const cooldownKey = (apiKey: string) =>
  `comment-ai:gemini-cooldown:${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;

// Uses Gemini's retryDelay when given; daily quotas wait an hour before the key is tried again.
function cooldownSeconds(err: ApiError) {
  if (/PerDay/i.test(err.message)) return 60 * 60;
  const retry = err.message.match(/"retryDelay":\s*"(\d+)s"/);
  return retry ? Math.max(5, Number(retry[1])) : 60;
}

async function setCooldown(apiKey: string, seconds: number) {
  await getStore().set(cooldownKey(apiKey), Date.now() + seconds * 1000, seconds);
}

/** Masked keys with their cooldown state, for the admin API. */
export async function geminiKeyStatus() {
  return Promise.all(
    geminiKeys().map(async (apiKey, i) => {
      const until = await getStore().get<number>(cooldownKey(apiKey));
      return { index: i, key: `…${apiKey.slice(-4)}`, available: !until, cooldownUntil: until ? new Date(until).toISOString() : null };
    }),
  );
}

// Flash-Lite is fast and the most generous on the free tier. Override with GEMINI_MODEL,
// e.g. gemini-3.6-flash. Check current IDs and free-tier limits in Google AI Studio.
export const MODEL = () => process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

export class NotConfiguredError extends Error {}
export class BlockedError extends Error {}
export class QuotaError extends Error {}
export class UpstreamError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

export async function generateComments(input: GenerateInput): Promise<string[]> {
  const keys = geminiKeys();
  if (!keys.length) throw new NotConfiguredError("GEMINI_API_KEY is not set");

  const store = getStore();
  const cooling = await Promise.all(keys.map((k) => store.get<number>(cooldownKey(k))));
  const available = keys.filter((_, i) => !cooling[i]);
  if (!available.length) throw new QuotaError("Gemini free-tier limit reached on all keys. Try again later.");

  let text: string | undefined;
  let lastError: Error | undefined;
  for (const [i, apiKey] of available.entries()) {
    try {
      text = await callGemini(apiKey, input);
      lastError = undefined;
      break;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      const label = `Gemini key …${apiKey.slice(-4)}`;
      if (err.status === 429) {
        const seconds = cooldownSeconds(err);
        console.warn(`${label} hit its limit, cooling down ${seconds}s`);
        await setCooldown(apiKey, seconds);
        lastError = new QuotaError("Gemini free-tier limit reached on all keys. Try again later.");
      } else if (err.status === 400 || err.status === 401 || err.status === 403) {
        console.error(`${label} rejected the request (${err.status}): ${err.message}`);
        // A bad key gets skipped for 10 minutes; a bad model or request fails on every key anyway.
        if (err.status !== 400 || /API key/i.test(err.message)) await setCooldown(apiKey, 600);
        lastError = new NotConfiguredError("Gemini key or model is invalid");
      } else {
        console.error(`Gemini error ${err.status}: ${err.message}`);
        throw new UpstreamError("AI request failed", `Gemini ${err.status}: ${err.message.slice(0, 500)}`);
      }
      if (i < available.length - 1) console.warn("Switching to the next Gemini key");
    }
  }
  if (lastError) throw lastError;

  if (!text) throw new BlockedError("Gemini returned no comment for this post.");
  const parsed = JSON.parse(text) as { comments?: unknown };
  const comments = Array.isArray(parsed.comments) ? parsed.comments : [];
  return comments
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, VARIANTS);
}

async function callGemini(apiKey: string, input: GenerateInput) {
  const response = await getClient(apiKey).models.generateContent({
    model: MODEL(),
    contents: buildUserPrompt(input),
    config: {
      systemInstruction: SYSTEM_PROMPT,
      temperature: 0.9,
      maxOutputTokens: 2048,
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "object",
        properties: { comments: { type: "array", items: { type: "string" } } },
        required: ["comments"],
      },
    },
  });
  if (response.promptFeedback?.blockReason) {
    throw new BlockedError("Gemini blocked this post. Try selecting a different part of it.");
  }
  return response.text;
}

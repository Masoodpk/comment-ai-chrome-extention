import { ApiError, GoogleGenAI } from "@google/genai";
import { createHash } from "node:crypto";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { VARIANTS, type GenerateInput } from "./schema";
import { getStore } from "./store";

// Keys come from GEMINI_API_KEYS (comma separated), GEMINI_API_KEY and GEMINI_API_KEY1, _2...
// When one hits its limit it is put on cooldown in the store and the next key is used in the
// same request. Free-tier limits are per Google Cloud project, so each key must come from a
// different project to add quota.
export const geminiKeys = () => {
  const numbered = Object.keys(process.env)
    .map((name) => name.match(/^GEMINI_API_KEY_?(\d+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => process.env[m[0]]!);
  const all = [process.env.GEMINI_API_KEYS ?? "", process.env.GEMINI_API_KEY ?? "", ...numbered]
    .flatMap((v) => v.split(","))
    .map((k) => k.trim())
    .filter(Boolean);
  return [...new Set(all)];
};

// Each request starts at the next key, so load is spread and no single key hits its
// per-minute limit first.
let rotation = 0;

const clients = new Map<string, GoogleGenAI>();
const getClient = (apiKey: string) => {
  let client = clients.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      // A hung call moves on to the next key instead of making the user wait.
      // Only for local testing against a mock server.
      httpOptions: { timeout: 12_000, ...(process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : {}) },
    });
    clients.set(apiKey, client);
  }
  return client;
};

const cooldownKey = (apiKey: string) =>
  `comment-ai:gemini-cooldown:${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;

// Gemini's daily free-tier quota resets at midnight Pacific time.
function secondsUntilPacificMidnight() {
  const now = new Date();
  const pacific = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const midnight = new Date(pacific);
  midnight.setHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((midnight.getTime() - pacific.getTime()) / 1000) + 60);
}

// A daily quota waits until it resets; a per-minute one uses Gemini's retryDelay.
function cooldownSeconds(err: ApiError) {
  if (/PerDay/i.test(err.message)) return secondsUntilPacificMidnight();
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
  const ready = keys.filter((_, i) => !cooling[i]);
  if (!ready.length) throw new QuotaError("Gemini free-tier limit reached on all keys. Try again later.");
  const start = rotation++ % ready.length;
  const available = [...ready.slice(start), ...ready.slice(0, start)];

  let text: string | undefined;
  let lastError: Error | undefined;
  for (const [i, apiKey] of available.entries()) {
    try {
      text = await callGemini(apiKey, input);
      lastError = undefined;
      break;
    } catch (err) {
      const label = `Gemini key …${apiKey.slice(-4)}`;
      if (!(err instanceof ApiError)) {
        // Timeouts and network errors: try the next key right away.
        if (err instanceof BlockedError || err instanceof SyntaxError) throw err;
        console.error(`${label} failed: ${err}`);
        // A key that timed out is skipped briefly so the next users don't wait on it too.
        if (err instanceof Error && err.name === "AbortError") await setCooldown(apiKey, 30);
        lastError = new UpstreamError("AI request failed", String(err).slice(0, 500));
        if (i < available.length - 1) console.warn("Switching to the next Gemini key");
        continue;
      }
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
        // 500/503 (Gemini overloaded): no cooldown, just try the next key.
        console.error(`${label} error ${err.status}: ${err.message}`);
        lastError = new UpstreamError("AI request failed", `Gemini ${err.status}: ${err.message.slice(0, 500)}`);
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

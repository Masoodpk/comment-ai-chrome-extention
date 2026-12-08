import { ApiError, GoogleGenAI } from "@google/genai";
import { createHash } from "node:crypto";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { VARIANTS, type GenerateInput } from "./schema";
import { loadPostImages, type PostImage } from "./images";
import { getStore } from "./store";

// Keys come from GEMINI_API_KEYS (comma separated), GEMINI_API_KEY and GEMINI_API_KEY1, _2...
// When one hits its limit it is put on cooldown in the store and the next key is used in the
// same request. Free-tier limits are per Google Cloud project, so each key must come from a
// different project to add quota.
/** Each key with the env variable it came from, so the dashboard can say which account it is. */
export const geminiKeyEntries = () => {
  const numbered = Object.keys(process.env)
    .map((name) => name.match(/^GEMINI_API_KEY_?(\d+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => m[0]);
  const seen = new Set<string>();
  return ["GEMINI_API_KEYS", "GEMINI_API_KEY", ...numbered].flatMap((name) => {
    const values = (process.env[name] ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    return values.flatMap((key, i) => {
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ key, name: values.length > 1 ? `${name}[${i}]` : name }];
    });
  });
};
export const geminiKeys = () => geminiKeyEntries().map((e) => e.key);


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

const keyId = (apiKey: string) => createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
const cooldownKey = (apiKey: string) => `comment-ai:gemini-cooldown:${keyId(apiKey)}`;

// Per-key usage, counted per Gemini quota day (midnight to midnight Pacific) and kept 8 days.
const pacificDay = (date = new Date()) => date.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const usageKey = (day: string) => `comment-ai:gemini-usage:${day}`;
const LAST_ERROR = "comment-ai:gemini-last-error";
type Outcome = "ok" | "limited" | "error";

async function recordUsage(apiKey: string, outcome: Outcome, error?: { status?: number; message: string }) {
  try {
    const store = getStore();
    await Promise.all([
      store.hincr(usageKey(pacificDay()), `${keyId(apiKey)}:${outcome}`, 8 * 24 * 60 * 60),
      error && store.hset(LAST_ERROR, keyId(apiKey), { at: new Date().toISOString(), ...error, message: readableError(error.message) }),
    ]);
  } catch (err) {
    console.error("Couldn't record Gemini key usage:", err); // never fail a request over stats
  }
}

// Gemini errors arrive as a JSON body; keep just its message for the dashboard.
function readableError(message: string) {
  try {
    return String(JSON.parse(message).error?.message ?? message).slice(0, 300);
  } catch {
    return message.slice(0, 300);
  }
}

type CooldownReason = "daily" | "minute" | "invalid" | "timeout";
type Cooldown = { until: number; since: number; reason: CooldownReason };
// Older entries stored only the end time as a number.
const readCooldown = (v: Cooldown | number | null): Cooldown | null =>
  v === null ? null : typeof v === "number" ? { until: v, since: v, reason: "minute" } : v;

// Gemini's daily free-tier quota resets at midnight Pacific time.
function secondsUntilPacificMidnight() {
  const now = new Date();
  const pacific = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const midnight = new Date(pacific);
  midnight.setHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((midnight.getTime() - pacific.getTime()) / 1000) + 60);
}

// A daily quota waits until it resets; a per-minute one uses Gemini's retryDelay.
function quotaCooldown(err: ApiError): [number, CooldownReason] {
  if (/PerDay/i.test(err.message)) return [secondsUntilPacificMidnight(), "daily"];
  const retry = err.message.match(/"retryDelay":\s*"(\d+)s"/);
  return [retry ? Math.max(5, Number(retry[1])) : 60, "minute"];
}

async function setCooldown(apiKey: string, seconds: number, reason: CooldownReason) {
  const now = Date.now();
  await getStore().set(cooldownKey(apiKey), { until: now + seconds * 1000, since: now, reason } satisfies Cooldown, seconds);
}

/** Every key's state and usage, for the admin API. Keys are masked. */
export async function geminiKeyStatus() {
  const store = getStore();
  const days = Array.from({ length: 7 }, (_, i) => pacificDay(new Date(Date.now() - i * 86_400_000)));
  const [usage, lastErrors] = await Promise.all([
    Promise.all(days.map((day) => store.hgetall<number>(usageKey(day)))),
    store.hgetall<{ at: string; status?: number; message: string }>(LAST_ERROR),
  ]);
  const quota = Number(process.env.GEMINI_KEY_DAILY_QUOTA) || null;
  return Promise.all(
    geminiKeyEntries().map(async ({ key: apiKey, name }, i) => {
      const id = keyId(apiKey);
      const cooldown = readCooldown(await store.get<Cooldown | number>(cooldownKey(apiKey)));
      const count = (dayUsage: Record<string, number>, outcome: Outcome) => Number(dayUsage[`${id}:${outcome}`] ?? 0);
      return {
        index: i,
        name,
        key: `…${apiKey.slice(-4)}`,
        available: !cooldown,
        state: cooldown?.reason ?? "available",
        cooldownSince: cooldown ? new Date(cooldown.since).toISOString() : null,
        cooldownUntil: cooldown ? new Date(cooldown.until).toISOString() : null,
        today: { ok: count(usage[0]!, "ok"), limited: count(usage[0]!, "limited"), error: count(usage[0]!, "error") },
        dailyQuota: quota,
        last7Days: days.map((day, d) => ({ day, ok: count(usage[d]!, "ok") })).reverse(),
        lastError: lastErrors[id] ?? null,
      };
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
  const cooling = await Promise.all(keys.map((k) => store.get<Cooldown | number>(cooldownKey(k))));
  // Keys are used in order: the first available key serves every request until it is limited,
  // then the next one takes over. The others stay untouched as backups.
  const available = keys.filter((_, i) => !cooling[i]);
  if (!available.length) throw new QuotaError("Gemini free-tier limit reached on all keys. Try again later.");

  // Downloaded once, before trying keys. Images that fail are skipped.
  const images = await loadPostImages(input.images);

  let text: string | undefined;
  let lastError: Error | undefined;
  for (const [i, apiKey] of available.entries()) {
    try {
      text = await callGemini(apiKey, input, images);
      await recordUsage(apiKey, "ok");
      lastError = undefined;
      break;
    } catch (err) {
      const label = `Gemini key …${apiKey.slice(-4)}`;
      if (!(err instanceof ApiError)) {
        // Timeouts and network errors: try the next key right away.
        if (err instanceof BlockedError || err instanceof SyntaxError) throw err;
        console.error(`${label} failed: ${err}`);
        const timedOut = err instanceof Error && err.name === "AbortError";
        await recordUsage(apiKey, "error", { message: timedOut ? "Timed out" : String(err) });
        // A key that timed out is skipped briefly so the next users don't wait on it too.
        if (timedOut) await setCooldown(apiKey, 30, "timeout");
        lastError = new UpstreamError("AI request failed", String(err).slice(0, 500));
        if (i < available.length - 1) console.warn("Switching to the next Gemini key");
        continue;
      }
      if (err.status === 429) {
        const [seconds, reason] = quotaCooldown(err);
        console.warn(`${label} hit its ${reason} limit, cooling down ${seconds}s`);
        await Promise.all([
          setCooldown(apiKey, seconds, reason),
          recordUsage(apiKey, "limited", { status: 429, message: err.message }),
        ]);
        lastError = new QuotaError("Gemini free-tier limit reached on all keys. Try again later.");
      } else if (err.status === 400 || err.status === 401 || err.status === 403) {
        console.error(`${label} rejected the request (${err.status}): ${err.message}`);
        await recordUsage(apiKey, "error", { status: err.status, message: err.message });
        // A bad key gets skipped for 10 minutes; a bad model or request fails on every key anyway.
        if (err.status !== 400 || /API key/i.test(err.message)) await setCooldown(apiKey, 600, "invalid");
        lastError = new NotConfiguredError("Gemini key or model is invalid");
      } else {
        // 500/503 (Gemini overloaded): no cooldown, just try the next key.
        console.error(`${label} error ${err.status}: ${err.message}`);
        await recordUsage(apiKey, "error", { status: err.status, message: err.message });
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

async function callGemini(apiKey: string, input: GenerateInput, images: PostImage[]) {
  const response = await getClient(apiKey).models.generateContent({
    model: MODEL(),
    contents: [
      {
        role: "user",
        parts: [
          { text: buildUserPrompt(input, images.map((i) => i.alt)) },
          ...images.map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.data } })),
        ],
      },
    ],
    config: {
      systemInstruction: SYSTEM_PROMPT,
      temperature: 0.7,
      maxOutputTokens: 2048,
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "object",
        // The short analysis comes first so the comments are written with it in mind.
        properties: {
          postType: { type: "string" },
          authorWants: { type: "string" },
          mainPoint: { type: "string" },
          comments: { type: "array", items: { type: "string" } },
        },
        required: ["postType", "authorWants", "mainPoint", "comments"],
        propertyOrdering: ["postType", "authorWants", "mainPoint", "comments"],
      },
    },
  });
  if (response.promptFeedback?.blockReason) {
    throw new BlockedError("Gemini blocked this post. Try selecting a different part of it.");
  }
  return response.text;
}

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { HTTPException } from "hono/http-exception";
import { createHash } from "node:crypto";
import { generateSchema, PLATFORMS, TONES, LENGTHS } from "./lib/schema";
import { BlockedError, generateComments, MODEL, NotConfiguredError, QuotaError, UpstreamError } from "./lib/ai";
import { getStore, hasRedis } from "./lib/store";
import { logRequest, type RequestStatus } from "./lib/monitor";
import admin from "./admin";

type Env = { Variables: { accessKey: string; userId: string } };

const PREFIX = "comment-ai";
const DAY = 60 * 60 * 24;
const dailyLimit = () => Number(process.env.DAILY_LIMIT ?? 50);
const today = () => new Date().toISOString().slice(0, 10);

const app = new Hono<Env>();

app.use("*", logger());
app.use(
  "/api/*",
  cors({
    // Extensions call from chrome-extension:// (and moz-extension:// on Firefox).
    origin: (origin) =>
      origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://") ? origin : null,
    allowHeaders: ["Content-Type", "Authorization", "X-User-Id"],
    allowMethods: ["GET", "POST", "OPTIONS"],
    maxAge: 86400,
  }),
);

app.get("/", (c) =>
  c.json({ name: "comment-ai", ok: true, endpoints: ["GET /health", "GET /api/options", "POST /api/generate", "GET /api/usage", "GET /api/history", "GET /admin/*"] }),
);

app.get("/health", (c) =>
  c.json({ ok: true, runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : "node", store: hasRedis() ? "redis" : "memory", model: MODEL() }),
);

app.get("/api/options", (c) => c.json({ platforms: PLATFORMS, tones: TONES, lengths: LENGTHS }));

// --- auth: Authorization: Bearer <access key> ---
app.use("/api/*", async (c, next) => {
  if (c.req.method === "OPTIONS" || c.req.path === "/api/options") return next();
  const key = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!key) throw new HTTPException(401, { message: "Missing access key" });
  const envKeys = (process.env.ACCESS_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const valid = envKeys.includes(key) || (await getStore().isMember(`${PREFIX}:keys`, key));
  if (!valid) throw new HTTPException(401, { message: "Invalid access key" });
  c.set("accessKey", key);
  // The extension sends a random per-install ID; requests without one are grouped by access key.
  const userId = c.req.header("X-User-Id")?.trim();
  c.set("userId", userId && /^[\w-]{1,64}$/.test(userId) ? userId : `key-${keyId(key)}`);
  await next();
});

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const keyId = (key: string) => sha256(key).slice(0, 16);

app.get("/api/usage", async (c) => {
  const used = (await getStore().get<number>(`${PREFIX}:usage:${keyId(c.get("accessKey"))}:${today()}`)) ?? 0;
  return c.json({ used, limit: dailyLimit(), remaining: Math.max(0, dailyLimit() - used) });
});

app.get("/api/history", async (c) => {
  const items = await getStore().list(`${PREFIX}:history:${keyId(c.get("accessKey"))}`, 20);
  return c.json({ items });
});

app.post("/api/generate", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = generateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
  }
  const { pageUrl, ...input } = parsed.data;
  const store = getStore();
  const id = keyId(c.get("accessKey"));
  const started = Date.now();
  const log = (status: RequestStatus, extra: { comments?: string[]; error?: string } = {}) =>
    logRequest({
      at: new Date().toISOString(),
      userId: c.get("userId"),
      keyId: id,
      platform: input.platform,
      pageUrl,
      tone: input.tone,
      length: input.length,
      language: input.language,
      postText: input.postText,
      author: input.author,
      replyTo: input.replyTo,
      instructions: input.instructions,
      status,
      ms: Date.now() - started,
      ...extra,
    });

  // Cache identical requests for 10 minutes (saves cost when the user re-clicks).
  const cacheKey = `${PREFIX}:cache:${sha256(JSON.stringify(input))}`;
  const cached = c.req.query("fresh") ? null : await store.get<string[]>(cacheKey);
  if (cached) {
    await log("cached", { comments: cached });
    return c.json({ comments: cached, cached: true });
  }

  // Only successful generations count toward the daily limit.
  const usageKey = `${PREFIX}:usage:${id}:${today()}`;
  if (((await store.get<number>(usageKey)) ?? 0) >= dailyLimit()) {
    const error = `Daily limit of ${dailyLimit()} generations reached`;
    await log("limited", { error });
    return c.json({ error }, 429);
  }

  try {
    const comments = await generateComments(input);
    const [used] = await Promise.all([
      store.incr(usageKey, DAY),
      store.set(cacheKey, comments, 600),
      store.pushLimited(
        `${PREFIX}:history:${id}`,
        { at: new Date().toISOString(), platform: input.platform, tone: input.tone, post: input.postText.slice(0, 200), comments },
        50,
      ),
      log("ok", { comments }),
    ]);
    return c.json({ comments, cached: false, remaining: Math.max(0, dailyLimit() - used) });
  } catch (err) {
    // The log keeps upstream details for debugging; the user only sees the short message.
    const error = err instanceof UpstreamError && err.detail ? err.detail : err instanceof Error ? err.message : String(err);
    await log("error", { error });
    if (err instanceof BlockedError) return c.json({ error: err.message }, 422);
    if (err instanceof QuotaError) return c.json({ error: err.message }, 429);
    if (err instanceof NotConfiguredError) {
      console.error(err.message);
      return c.json({ error: "Server AI key is not configured correctly" }, 500);
    }
    if (err instanceof UpstreamError) return c.json({ error: err.message }, 502);
    throw err;
  }
});

app.route("/admin", admin);

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

app.notFound((c) => c.json({ error: "Not found" }, 404));

// Vercel's Hono preset picks up this default export; `bun run src/index.ts` serves it locally on :3000.
export default app;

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
import { dashboardHtml } from "./dashboard";

type Env = { Variables: { userId: string; ipHash: string } };

const PREFIX = "comment-ai";
const DAY = 60 * 60 * 24;
const dailyLimit = () => Number(process.env.DAILY_LIMIT ?? 50);
// Caps one network even if it fakes many user IDs.
const ipDailyLimit = () => Number(process.env.IP_DAILY_LIMIT ?? 200);
const today = () => new Date().toISOString().slice(0, 10);

const app = new Hono<Env>();

app.use("*", logger());
app.use(
  "/api/*",
  cors({
    // Extensions call from chrome-extension:// (and moz-extension:// on Firefox).
    origin: (origin) =>
      origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://") ? origin : null,
    allowHeaders: ["Content-Type", "X-User-Id"],
    allowMethods: ["GET", "POST", "OPTIONS"],
    maxAge: 86400,
  }),
);

app.get("/", (c) =>
  c.json({ name: "comment-ai", ok: true, endpoints: ["GET /health", "GET /api/options", "POST /api/generate", "GET /api/usage", "GET /api/history", "GET /dashboard", "GET /admin/*"] }),
);

app.get("/health", (c) =>
  c.json({ ok: true, runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : "node", store: hasRedis() ? "redis" : "memory", model: MODEL() }),
);

app.get("/api/options", (c) => c.json({ platforms: PLATFORMS, tones: TONES, lengths: LENGTHS }));

// Admin dashboard (the page is public; its data needs the admin key).
app.get("/dashboard", (c) => c.html(dashboardHtml));

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// --- who is calling: the extension sends a random ID per install (no login, no access key) ---
app.use("/api/*", async (c, next) => {
  if (c.req.method === "OPTIONS" || c.req.path === "/api/options") return next();
  const userId = c.req.header("X-User-Id")?.trim();
  if (!userId || !/^[\w-]{8,64}$/.test(userId)) throw new HTTPException(400, { message: "Missing user ID" });
  c.set("userId", userId);
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
  // Only a hash is kept, enough to spot abuse from one network without storing the address.
  c.set("ipHash", sha256(`comment-ai:${ip}`).slice(0, 16));
  await next();
});

app.get("/api/usage", async (c) => {
  const used = (await getStore().get<number>(`${PREFIX}:usage:${c.get("userId")}:${today()}`)) ?? 0;
  return c.json({ used, limit: dailyLimit(), remaining: Math.max(0, dailyLimit() - used) });
});

app.get("/api/history", async (c) => {
  const items = await getStore().list(`${PREFIX}:history:${c.get("userId")}`, 20);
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
  const id = c.get("userId");
  const started = Date.now();
  const log = (status: RequestStatus, extra: { comments?: string[]; error?: string } = {}) =>
    logRequest({
      at: new Date().toISOString(),
      userId: id,
      ipHash: c.get("ipHash"),
      platform: input.platform,
      pageUrl,
      tone: input.tone,
      length: input.length,
      language: input.language,
      postText: input.postText,
      author: input.author,
      replyTo: input.replyTo,
      instructions: input.instructions,
      images: input.images?.map((i) => i.url),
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
  const ipUsageKey = `${PREFIX}:ip-usage:${c.get("ipHash")}:${today()}`;
  const [used, ipUsed] = await Promise.all([store.get<number>(usageKey), store.get<number>(ipUsageKey)]);
  if ((used ?? 0) >= dailyLimit() || (ipUsed ?? 0) >= ipDailyLimit()) {
    const error = "Daily limit reached. Try again tomorrow.";
    await log("limited", { error });
    return c.json({ error }, 429);
  }

  try {
    const comments = await generateComments(input);
    const [usedNow] = await Promise.all([
      store.incr(usageKey, DAY),
      store.incr(ipUsageKey, DAY),
      store.set(cacheKey, comments, 600),
      store.pushLimited(
        `${PREFIX}:history:${id}`,
        { at: new Date().toISOString(), platform: input.platform, tone: input.tone, post: input.postText.slice(0, 200), comments },
        50,
      ),
      log("ok", { comments }),
    ]);
    return c.json({ comments, cached: false, remaining: Math.max(0, dailyLimit() - usedNow) });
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

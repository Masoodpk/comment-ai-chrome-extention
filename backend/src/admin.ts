import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { timingSafeEqual } from "node:crypto";
import { geminiKeyStatus, MODEL } from "./lib/ai";
import {
  LOG_KEY,
  PLATFORM_COUNT,
  STATUS_COUNT,
  USERS_COUNT,
  USERS_LAST_SEEN,
  userLogKey,
  type RequestLog,
} from "./lib/monitor";
import { getStore, hasRedis } from "./lib/store";

/** Monitoring API. All routes need `Authorization: Bearer <ADMIN_KEY>`. */
const admin = new Hono();

const sameKey = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

admin.use("*", async (c, next) => {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) throw new HTTPException(503, { message: "Admin API is disabled: set ADMIN_KEY" });
  const key = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
  if (!sameKey(key, adminKey)) throw new HTTPException(401, { message: "Invalid admin key" });
  await next();
});

// GET /admin/requests?userId=&platform=&status=&q=&limit=50&offset=0
// Newest first. Filters are applied while scanning, so `nextOffset` continues where this page stopped.
admin.get("/requests", async (c) => {
  const { userId, platform, status, q } = c.req.query();
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
  let offset = Math.max(Number(c.req.query("offset")) || 0, 0);
  const listKey = userId ? userLogKey(userId) : LOG_KEY;
  const search = q?.toLowerCase();
  const matches = (r: RequestLog) =>
    (!platform || r.platform === platform) &&
    (!status || r.status === status) &&
    (!search || r.postText.toLowerCase().includes(search) || r.pageUrl?.toLowerCase().includes(search));

  const store = getStore();
  const items: RequestLog[] = [];
  const CHUNK = 100;
  let done = false;
  while (items.length < limit) {
    const chunk = await store.list<RequestLog>(listKey, CHUNK, offset);
    for (const [i, r] of chunk.entries()) {
      if (!matches(r)) continue;
      items.push(r);
      if (items.length === limit) {
        offset += i + 1;
        break;
      }
    }
    if (items.length === limit) break;
    offset += chunk.length;
    if (chunk.length < CHUNK) {
      done = true;
      break;
    }
  }
  return c.json({ items, nextOffset: done ? null : offset });
});

admin.get("/requests/:id", async (c) => {
  const id = c.req.param("id");
  const store = getStore();
  for (let offset = 0; ; offset += 100) {
    const chunk = await store.list<RequestLog>(LOG_KEY, 100, offset);
    const hit = chunk.find((r) => r.id === id);
    if (hit) return c.json(hit);
    if (chunk.length < 100) return c.json({ error: "Not found" }, 404);
  }
});

// Everyone who has sent a request, most recently active first.
admin.get("/users", async (c) => {
  const store = getStore();
  const [counts, lastSeen] = await Promise.all([
    store.hgetall<number>(USERS_COUNT),
    store.hgetall<string>(USERS_LAST_SEEN),
  ]);
  const users = Object.entries(counts)
    .map(([userId, requests]) => ({ userId, requests: Number(requests), lastSeen: lastSeen[userId] ?? null }))
    .sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
  return c.json({ users });
});

admin.get("/stats", async (c) => {
  const store = getStore();
  const [platforms, statuses, users, geminiKeys] = await Promise.all([
    store.hgetall<number>(PLATFORM_COUNT),
    store.hgetall<number>(STATUS_COUNT),
    store.hgetall<number>(USERS_COUNT),
    geminiKeyStatus(),
  ]);
  const toNumbers = (h: Record<string, number>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, Number(v)]));
  return c.json({
    store: hasRedis() ? "redis" : "memory",
    model: MODEL(),
    totalRequests: Object.values(statuses).reduce((sum, n) => sum + Number(n), 0),
    users: Object.keys(users).length,
    platforms: toNumbers(platforms),
    statuses: toNumbers(statuses),
    geminiKeys,
  });
});

export default admin;

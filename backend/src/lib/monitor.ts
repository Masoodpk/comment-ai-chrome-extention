import { getStore } from "./store";
import type { GenerateInput } from "./schema";

/**
 * Request log for the admin API: every /api/generate call with who sent it, from which
 * platform/page, the post content and the result. Kept in the same store as everything else
 * (Upstash Redis when configured, memory locally).
 */
export type RequestStatus = "ok" | "cached" | "limited" | "error";

export type RequestLog = {
  id: string;
  at: string;
  userId: string;
  ipHash: string;
  platform: GenerateInput["platform"];
  pageUrl?: string;
  tone: GenerateInput["tone"];
  length: GenerateInput["length"];
  language: string;
  postText: string;
  author?: string;
  replyTo?: string;
  instructions?: string;
  images?: string[];
  comments?: string[];
  status: RequestStatus;
  error?: string;
  ms: number;
};

const PREFIX = "comment-ai:monitor";
export const LOG_KEY = `${PREFIX}:requests`;
export const userLogKey = (userId: string) => `${PREFIX}:user:${userId}`;
export const USERS_COUNT = `${PREFIX}:users:count`;
export const USERS_LAST_SEEN = `${PREFIX}:users:lastSeen`;
export const PLATFORM_COUNT = `${PREFIX}:platforms`;
export const STATUS_COUNT = `${PREFIX}:statuses`;

const maxLogs = () => Number(process.env.MONITOR_MAX_LOGS ?? 2000);
const PER_USER_LOGS = 200;

// Logging must never break a generation, so failures are only printed.
export async function logRequest(entry: Omit<RequestLog, "id">) {
  const log: RequestLog = { id: crypto.randomUUID(), ...entry };
  const store = getStore();
  try {
    await Promise.all([
      store.pushLimited(LOG_KEY, log, maxLogs()),
      store.pushLimited(userLogKey(log.userId), log, PER_USER_LOGS),
      store.hincr(USERS_COUNT, log.userId),
      store.hset(USERS_LAST_SEEN, log.userId, log.at),
      store.hincr(PLATFORM_COUNT, log.platform),
      store.hincr(STATUS_COUNT, log.status),
    ]);
  } catch (err) {
    console.error("[monitor] failed to log request", err);
  }
}

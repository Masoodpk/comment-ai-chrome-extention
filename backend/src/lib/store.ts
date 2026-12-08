import { RedisClient } from "bun";

/**
 * Small key-value layer that replaces the old Nitro + Redis storage.
 * Uses Bun's built-in Redis client when REDIS_URL is set (any Redis: redis:// or rediss://),
 * and an in-memory map otherwise (fine for local dev only). Values are stored as JSON.
 */
export interface Store {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  incr(key: string, ttlSeconds: number): Promise<number>;
  isMember(setKey: string, member: string): Promise<boolean>;
  pushLimited(listKey: string, value: unknown, max: number): Promise<void>;
  list<T>(listKey: string, count: number, offset?: number): Promise<T[]>;
  hincr(hashKey: string, field: string, ttlSeconds?: number): Promise<void>;
  hset(hashKey: string, field: string, value: unknown): Promise<void>;
  hgetall<T>(hashKey: string): Promise<Record<string, T>>;
}

const encode = (value: unknown) => JSON.stringify(value);
const decode = <T>(raw: string): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return raw as T; // plain strings, e.g. members added with redis-cli
  }
};

class RedisStore implements Store {
  constructor(private redis: RedisClient) {}
  async get<T>(key: string) {
    const raw = await this.redis.get(key);
    return raw === null ? null : decode<T>(raw);
  }
  async set(key: string, value: unknown, ttlSeconds?: number) {
    if (ttlSeconds) await this.redis.set(key, encode(value), "EX", ttlSeconds);
    else await this.redis.set(key, encode(value));
  }
  async incr(key: string, ttlSeconds: number) {
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, ttlSeconds);
    return count;
  }
  async isMember(setKey: string, member: string) {
    return this.redis.sismember(setKey, member);
  }
  async pushLimited(listKey: string, value: unknown, max: number) {
    await this.redis.lpush(listKey, encode(value));
    await this.redis.ltrim(listKey, 0, max - 1);
  }
  async list<T>(listKey: string, count: number, offset = 0) {
    return (await this.redis.lrange(listKey, offset, offset + count - 1)).map((raw) => decode<T>(raw));
  }
  async hincr(hashKey: string, field: string, ttlSeconds?: number) {
    const count = await this.redis.hincrby(hashKey, field, 1);
    if (ttlSeconds && count === 1) await this.redis.expire(hashKey, ttlSeconds);
  }
  async hset(hashKey: string, field: string, value: unknown) {
    await this.redis.hset(hashKey, { [field]: encode(value) });
  }
  async hgetall<T>(hashKey: string) {
    const hash = await this.redis.hgetall(hashKey);
    return Object.fromEntries(Object.entries(hash).map(([k, v]) => [k, decode<T>(v)]));
  }
}

class MemoryStore implements Store {
  private data = new Map<string, { value: unknown; expires?: number }>();
  private read(key: string) {
    const hit = this.data.get(key);
    if (!hit) return undefined;
    if (hit.expires && hit.expires < Date.now()) {
      this.data.delete(key);
      return undefined;
    }
    return hit.value;
  }
  async get<T>(key: string) {
    return (this.read(key) as T) ?? null;
  }
  async set(key: string, value: unknown, ttlSeconds?: number) {
    this.data.set(key, { value, expires: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined });
  }
  async incr(key: string, ttlSeconds: number) {
    const current = (this.read(key) as number | undefined) ?? 0;
    const existing = this.data.get(key);
    const expires = current > 0 && existing?.expires ? existing.expires : Date.now() + ttlSeconds * 1000;
    this.data.set(key, { value: current + 1, expires });
    return current + 1;
  }
  async isMember(setKey: string, member: string) {
    const set = this.read(setKey) as Set<string> | undefined;
    return set?.has(member) ?? false;
  }
  async pushLimited(listKey: string, value: unknown, max: number) {
    const list = ((this.read(listKey) as unknown[]) ?? []).slice();
    list.unshift(value);
    this.data.set(listKey, { value: list.slice(0, max) });
  }
  async list<T>(listKey: string, count: number, offset = 0) {
    return (((this.read(listKey) as T[]) ?? []) as T[]).slice(offset, offset + count);
  }
  private hash(hashKey: string, ttlSeconds?: number) {
    let hash = this.read(hashKey) as Record<string, unknown> | undefined;
    if (!hash) this.data.set(hashKey, { value: (hash = {}), expires: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined });
    return hash;
  }
  async hincr(hashKey: string, field: string, ttlSeconds?: number) {
    const hash = this.hash(hashKey, ttlSeconds);
    hash[field] = ((hash[field] as number | undefined) ?? 0) + 1;
  }
  async hset(hashKey: string, field: string, value: unknown) {
    this.hash(hashKey)[field] = value;
  }
  async hgetall<T>(hashKey: string) {
    return { ...this.hash(hashKey) } as Record<string, T>;
  }
}

let store: Store | undefined;

const redisUrl = () => process.env.REDIS_URL ?? process.env.KV_URL;

export function getStore(): Store {
  if (store) return store;
  const url = redisUrl();
  if (url) {
    store = new RedisStore(new RedisClient(url));
  } else {
    console.warn("[store] No REDIS_URL found, using in-memory store");
    store = new MemoryStore();
  }
  return store;
}

export const hasRedis = () => Boolean(redisUrl());

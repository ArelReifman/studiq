/**
 * When Redis (the shared counter) fails, the limits keep working from memory.
 *
 * The old behavior let every request through during an outage, which turned the
 * limits off, including the ones that protect the paid AI routes. A failing
 * Redis must neither lock users out nor remove the limits.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Runs before the imports below: rate-limit.ts decides at load time whether
// Redis is configured, so the variables must already be set by then.
const redis = vi.hoisted(() => {
  process.env["UPSTASH_REDIS_REST_URL"] = "https://redis.test";
  process.env["UPSTASH_REDIS_REST_TOKEN"] = "token";
  return { fail: true, counts: new Map<string, number>(), calls: 0 };
});

vi.mock("@upstash/redis", () => ({
  Redis: class {
    pipeline() {
      let key = "";
      const p = {
        incr(k: string) { key = k; return p; },
        ttl(_k: string) { return p; },
        async exec() {
          redis.calls++;
          if (redis.fail) throw new Error("redis is down");
          const n = (redis.counts.get(key) ?? 0) + 1;
          redis.counts.set(key, n);
          return [n, 60];
        },
      };
      return p;
    }
    async expire() { return 1; }
  },
}));
vi.mock("../lib/audit.js", () => ({ audit: vi.fn(async () => {}) }));

import { Hono } from "hono";
import { rateLimit } from "./rate-limit.js";

function appWith(max: number) {
  const app = new Hono();
  app.use("*", rateLimit(max, 60_000));
  app.get("/x", (c) => c.json({ ok: true }));
  return app;
}
let ipCounter = 0;
const freshIp = () => `10.9.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
const hit = (app: Hono, ip: string) => app.request("/x", { headers: { "x-forwarded-for": ip } });

describe("rate limit while Redis is down", () => {
  beforeEach(() => { redis.fail = true; redis.counts.clear(); redis.calls = 0; });
  afterEach(() => vi.restoreAllMocks());

  it("normal use is not affected: requests under the limit pass", async () => {
    const app = appWith(5);
    const ip = freshIp();
    for (let i = 0; i < 5; i++) expect((await hit(app, ip)).status).toBe(200);
  });

  it("the limit still holds: the request over it gets 429 with Retry-After", async () => {
    const app = appWith(3);
    const ip = freshIp();
    for (let i = 0; i < 3; i++) expect((await hit(app, ip)).status).toBe(200);
    const blocked = await hit(app, ip);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: "Too many requests" });
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("one client over the limit does not block another", async () => {
    const app = appWith(2);
    const a = freshIp();
    const b = freshIp();
    for (let i = 0; i < 3; i++) await hit(app, a);
    expect((await hit(app, a)).status).toBe(429);
    expect((await hit(app, b)).status).toBe(200);
  });

  it("different limits do not share a counter", async () => {
    const strict = appWith(1);
    const loose = appWith(100);
    const ip = freshIp();
    await hit(strict, ip);
    expect((await hit(strict, ip)).status).toBe(429);
    expect((await hit(loose, ip)).status).toBe(200);
  });

  it("logs the outage once a minute, not once per request", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      const app = appWith(1000);
      const ip = freshIp();
      for (let i = 0; i < 20; i++) await hit(app, ip);
      expect(spy.mock.calls.filter(([m]) => String(m).includes("Redis check failed"))).toHaveLength(1);
      vi.setSystemTime(new Date("2030-01-01T00:01:01Z"));
      await hit(app, ip);
      expect(spy.mock.calls.filter(([m]) => String(m).includes("Redis check failed"))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("rate limit while Redis works", () => {
  beforeEach(() => { redis.fail = false; redis.counts.clear(); redis.calls = 0; });

  it("counts in Redis, shared between servers, and enforces the limit", async () => {
    const app = appWith(2);
    const ip = freshIp();
    expect((await hit(app, ip)).status).toBe(200);
    expect((await hit(app, ip)).status).toBe(200);
    expect((await hit(app, ip)).status).toBe(429);
    expect(redis.calls).toBe(3);
    expect([...redis.counts.values()]).toContain(3);
  });

  it("goes back to Redis as soon as it recovers", async () => {
    const app = appWith(5);
    const ip = freshIp();
    redis.fail = true;
    await hit(app, ip);
    redis.fail = false;
    redis.calls = 0;
    await hit(app, ip);
    expect(redis.calls).toBe(1);
  });
});

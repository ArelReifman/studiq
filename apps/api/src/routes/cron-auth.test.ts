/**
 * The cron routes are open only to a caller who knows CRON_SECRET.
 * Vercel Cron sends it as `Authorization: Bearer <CRON_SECRET>`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const worker = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../services/calendar-sync-worker.js", () => ({ runCalendarSyncBatch: worker.run }));

import { cronRoutes } from "./cron.js";

const SECRET = "s3cr3t-value-for-tests";
const call = (headers: Record<string, string> = {}) => cronRoutes.request("/sync-calendar", { headers });

describe("cron secret gate", () => {
  const saved = process.env["CRON_SECRET"];
  beforeEach(() => {
    process.env["CRON_SECRET"] = SECRET;
    worker.run.mockReset();
    worker.run.mockResolvedValue({ processed: 0 });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env["CRON_SECRET"];
    else process.env["CRON_SECRET"] = saved;
  });

  it("runs the worker for the right secret", async () => {
    const res = await call({ authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, processed: 0 });
    expect(worker.run).toHaveBeenCalledTimes(1);
  });

  it("refuses a request with no header", async () => {
    expect((await call()).status).toBe(401);
    expect(worker.run).not.toHaveBeenCalled();
  });

  it("refuses a wrong secret of the same length, a prefix, and a longer one", async () => {
    for (const wrong of ["Bearer " + "x".repeat(SECRET.length), `Bearer ${SECRET.slice(0, -1)}`, `Bearer ${SECRET}extra`, SECRET, `bearer ${SECRET}`, "Bearer "]) {
      expect((await call({ authorization: wrong })).status, wrong).toBe(401);
    }
    expect(worker.run).not.toHaveBeenCalled();
  });

  it("refuses everything when the secret is not configured, even an empty bearer", async () => {
    delete process.env["CRON_SECRET"];
    expect((await call({ authorization: "Bearer " })).status).toBe(503);
    expect((await call({ authorization: `Bearer ${SECRET}` })).status).toBe(503);
    expect(worker.run).not.toHaveBeenCalled();
  });
});

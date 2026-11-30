/**
 * google-calendar token handling tests
 *
 * Covers the "stays connected" behaviour:
 *   1. A token that is about to expire (< 60s left) is refreshed *before* the
 *      Calendar API call, not after Google rejects it.
 *   2. A 401 from the Calendar API forces one refresh and one retry.
 *   3. No stored connection → no Google calls at all.
 *   4. A transient refresh failure (5xx) does NOT delete the stored connection;
 *      only invalid_grant does.
 *
 * The DB is a tiny in-memory fake keyed by table; fetch is stubbed.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({
  tokenRow: null as null | {
    teacher_id: string;
    access_token: string;
    refresh_token: string;
    expires_at: Date;
  },
  deleted: false,
}));

vi.mock("../db/client.js", async () => {
  const schema = await import("../db/schema.js");
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table === schema.teacherGoogleTokens) {
              return state.tokenRow ? [state.tokenRow] : [];
            }
            return [{ email: "student@example.com", full_name: "Student Name" }];
          },
        }),
      }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: async () => {
          if (state.tokenRow) Object.assign(state.tokenRow, patch);
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        state.deleted = true;
        state.tokenRow = null;
      },
    }),
  };
  return { db };
});

import { createCalendarEvent, deleteCalendarEvent } from "./google-calendar.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const booking = {
  date: "2026-12-01",
  start_time: "10:00",
  end_time: "11:00",
  student_id: "student-1",
  teacher_id: "teacher-1",
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  state.deleted = false;
  state.tokenRow = {
    teacher_id: "teacher-1",
    access_token: "old-token",
    refresh_token: "refresh-1",
    expires_at: new Date(Date.now() + 30 * 60_000),
  };
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

function calendarCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes("/calendar/v3/"));
}
function authHeader(call: unknown[]) {
  const init = call[1] as RequestInit;
  return (init.headers as Record<string, string>)["Authorization"];
}

describe("google-calendar token handling", () => {
  it("uses the stored token when it is still valid", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "evt-1" }));

    await expect(createCalendarEvent(booking)).resolves.toBe("evt-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authHeader(calendarCalls()[0]!)).toBe("Bearer old-token");
  });

  it("refreshes a token that expires within 60s before calling Calendar", async () => {
    state.tokenRow!.expires_at = new Date(Date.now() + 20_000);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "new-token", expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "evt-2" }));

    await expect(createCalendarEvent(booking)).resolves.toBe("evt-2");
    expect(fetchMock.mock.calls[0]![0]).toBe(TOKEN_URL);
    expect(authHeader(calendarCalls()[0]!)).toBe("Bearer new-token");
  });

  it("on a Calendar 401, refreshes once and retries", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "new-token", expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "evt-3" }));

    await expect(createCalendarEvent(booking)).resolves.toBe("evt-3");
    const calls = calendarCalls();
    expect(calls).toHaveLength(2);
    expect(authHeader(calls[0]!)).toBe("Bearer old-token");
    expect(authHeader(calls[1]!)).toBe("Bearer new-token");
    expect(state.deleted).toBe(false);
  });

  it("makes no Google calls when the teacher has no connection", async () => {
    state.tokenRow = null;

    await expect(createCalendarEvent(booking)).resolves.toBeNull();
    await deleteCalendarEvent("teacher-1", "evt-x");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the connection on a transient refresh failure", async () => {
    state.tokenRow!.expires_at = new Date(Date.now() - 1000);
    fetchMock.mockResolvedValueOnce(new Response("backend error", { status: 503 }));

    await expect(createCalendarEvent(booking)).rejects.toThrow(/refresh failed/);
    expect(state.deleted).toBe(false);
    expect(state.tokenRow).not.toBeNull();
  });

  it("deletes the connection only on invalid_grant", async () => {
    state.tokenRow!.expires_at = new Date(Date.now() - 1000);
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: "invalid_grant" }));

    await expect(createCalendarEvent(booking)).rejects.toThrow(/refresh failed/);
    expect(state.deleted).toBe(true);
  });
});

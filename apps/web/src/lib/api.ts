import { supabase } from "@/lib/supabase";

const API_URL = process.env["NEXT_PUBLIC_API_URL"] ?? "/api";

/**
 * Try to parse an HTTP error response into a human-readable message.
 * - JSON bodies: use `.error` or `.message` field
 * - Non-JSON bodies (HTML error pages, plain text): include status + snippet
 */
async function parseErrorResponse(res: Response): Promise<string> {
  const ct = res.headers.get("content-type") ?? "";
  try {
    if (ct.includes("application/json")) {
      const body = (await res.json()) as {
        error?: string | { issues?: Array<{ message?: string }> };
        message?: string;
      };
      const err = body.error;
      if (typeof err === "string") return err;
      if (err && typeof err === "object" && Array.isArray(err.issues)) {
        return err.issues.map((i) => i.message).filter(Boolean).join(", ") ||
          `HTTP ${res.status}`;
      }
      return body.message ?? `HTTP ${res.status}`;
    }
    const text = await res.text();
    const snippet = text.slice(0, 120).replace(/\s+/g, " ").trim();
    return snippet
      ? `HTTP ${res.status}: ${snippet}`
      : `HTTP ${res.status} ${res.statusText}`;
  } catch {
    return `HTTP ${res.status} ${res.statusText}`;
  }
}

class ApiClient {
  private token: string | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  /**
   * The freshest JWT available. supabase.auth.getSession() transparently
   * refreshes an expired session, so a device that was idle for hours still
   * sends a valid token. Falls back to the token set via setToken().
   */
  private async currentToken(): Promise<string | null> {
    // Logged out (clearAuth → setToken(null)): send no token at all. Logout
    // doesn't call supabase.auth.signOut(), so the Supabase session may still
    // exist and must not resurrect a logged-out user.
    if (!this.token || typeof window === "undefined") return this.token;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (token) {
        this.token = token;
        return token;
      }
    } catch {
      // fall through to the cached token
    }
    return this.token;
  }

  /**
   * Refuse to act for anyone other than the user this tab shows. Every tab
   * shares one login: when another tab signs in as someone else, or signs
   * out, this tab's screen still shows the previous user while the shared
   * session (and so the token) is no longer theirs. Instead of sending, the
   * tab follows the change and reloads (lib/session-sync.ts). Loaded lazily,
   * like the store below, to keep api.ts ↔ store/auth.ts free of an
   * import-time cycle.
   */
  private async assertSameUser(token: string | null, path: string): Promise<void> {
    if (typeof window === "undefined" || path === "/auth/logout") return;
    const [{ useAuthStore }, sync] = await Promise.all([
      import("@/store/auth"),
      import("@/lib/session-sync"),
    ]);
    const me = useAuthStore.getState().user?.id ?? null;
    const sub = sync.tokenUserId(token);
    if (sync.isStale() || (me && sub && sub !== me)) {
      sync.followSessionChange();
      throw new Error("The signed-in user changed in another tab");
    }
  }

  /** Force a session refresh. Returns the new JWT, or null if the session is gone. */
  private async refreshToken(): Promise<string | null> {
    if (!this.token) return null;
    try {
      const { data } = await supabase.auth.refreshSession();
      const token = data.session?.access_token ?? null;
      if (token) this.token = token;
      return token;
    } catch {
      return null;
    }
  }

  private async request<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      ...(options.headers as Record<string, string>),
    };

    const send = async (token: string | null): Promise<Response> => {
      const h = { ...headers };
      if (token) h["Authorization"] = `Bearer ${token}`;
      try {
        return await fetch(`${API_URL}${path}`, { ...options, headers: h, credentials: "include" });
      } catch {
        throw new Error(
          `Cannot reach the API (${API_URL}). Start the backend (e.g. pnpm dev from the repo root) and set DATABASE_URL so the API can start.`
        );
      }
    };

    // Credential endpoints (login, register, …): a 401 there means "wrong
    // credentials", not "session expired". Everything else — including
    // /auth/google/* — needs a live session.
    const isCredentialEndpoint =
      path.startsWith("/auth/") && !path.startsWith("/auth/google");

    const token = await this.currentToken();
    await this.assertSameUser(token, path);
    let res = await send(token);

    // The JWT persisted in localStorage may have expired while the device was
    // idle (phone/iPad reopened hours later). Refresh once and retry before
    // concluding the session is dead.
    if (res.status === 401 && !isCredentialEndpoint && typeof window !== "undefined") {
      const fresh = await this.refreshToken();
      if (fresh) {
        await this.assertSameUser(fresh, path);
        res = await send(fresh);
      }
    }

    if (!res.ok) {
      // Still 401 after a refresh → the session really is gone; force re-login
      // so the user doesn't get silent failures.
      if (res.status === 401 && !isCredentialEndpoint && typeof window !== "undefined") {
        const { useAuthStore } = await import("@/store/auth");
        useAuthStore.getState().clearAuth();
        window.location.href = "/login";
        throw new Error("Session expired — redirecting to login");
      }
      // The API moved this account back to 'pending' (a student returning
      // after a long break, see apps/api/src/lib/inactivity.ts) while the
      // browser still thinks it is approved. Record the new status so the
      // routing cookie agrees, then show the pending screen instead of a
      // page full of errors.
      if (res.status === 403 && typeof window !== "undefined") {
        const body = (await res
          .clone()
          .json()
          .catch(() => null)) as { status?: string } | null;
        if (body?.status === "pending") {
          const { useAuthStore } = await import("@/store/auth");
          const { user, token } = useAuthStore.getState();
          if (user && token) {
            useAuthStore.getState().setAuth({ ...user, status: "pending" }, token);
          }
          if (!window.location.pathname.startsWith("/auth/pending")) {
            window.location.href = "/auth/pending";
          }
          throw new Error("Account pending approval — redirecting");
        }
      }
      throw new Error(await parseErrorResponse(res));
    }

    return res.json() as Promise<T>;
  }

  get<T>(path: string) {
    return this.request<T>(path);
  }

  post<T>(path: string, body: unknown) {
    return this.request<T>(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  patch<T>(path: string, body: unknown) {
    return this.request<T>(path, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  put<T>(path: string, body: unknown) {
    return this.request<T>(path, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  delete<T>(path: string) {
    return this.request<T>(path, { method: "DELETE" });
  }

  /**
   * Direct-to-Supabase upload. Bypasses Vercel's 4.5MB body size limit by
   * uploading the file straight to Supabase Storage using a signed URL.
   *
   * Flow:
   *   1. POST to `signPath` → { signedUrl, token, path }
   *   2. PUT file to Supabase Storage via the signed URL
   *   3. POST to `confirmPath` with { file_name, path } → DB record updated
   */
  async uploadDirect<T>(
    signPath: string,
    confirmPath: string,
    file: File
  ): Promise<T> {
    // 1. Ask our API for a signed upload URL
    const signed = await this.post<{
      signedUrl: string;
      token: string;
      path: string;
    }>(signPath, {
      file_name: file.name,
      content_type: file.type || "application/octet-stream",
      size: file.size,
    });

    // 2. Upload directly to Supabase Storage — does NOT go through Vercel
    const { error: uploadError } = await supabase.storage
      .from("uploads")
      .uploadToSignedUrl(signed.path, signed.token, file, {
        contentType: file.type || "application/octet-stream",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(`Upload failed: ${uploadError.message}`);
    }

    // 3. Confirm with our API — updates the DB row with the public URL
    return this.post<T>(confirmPath, {
      file_name: file.name,
      path: signed.path,
    });
  }

  /** @deprecated Use uploadDirect — plain multipart uploads hit Vercel's 4.5MB body limit. */
  async upload<T>(path: string, file: File): Promise<T> {
    const headers: Record<string, string> = {
      "X-Requested-With": "XMLHttpRequest",
    };

    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    const formData = new FormData();
    formData.append("file", file);

    const res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers,
      body: formData,
      credentials: "include",
    });

    if (!res.ok) {
      throw new Error(await parseErrorResponse(res));
    }

    return res.json() as Promise<T>;
  }
}

export const api = new ApiClient();

// ─── Learning Resources (formula sheets, summaries, …) ──────────────────────
// All access flows through the API — the table is server-only (Template B,
// see docs/SUPABASE_DATA_API_GRANTS.md). Uploads use the sign+confirm flow
// to bypass Vercel's 4.5 MB body limit.

import type { LearningResource, LearningResourceVisibility } from "@studiq/types";

export interface UploadResourceMeta {
  course_id: string;
  topic_id?: string | null;
  /** When set, the resource is private to that one student. Null/omitted
   *  makes it a shared course resource visible to all students of the
   *  uploading teacher. */
  student_id?: string | null;
  title: string;
  description?: string | null;
  visibility?: LearningResourceVisibility;
}

export const learningResourcesApi = {
  listForTeacher(courseId: string, topicId?: string, studentId?: string) {
    const qs = new URLSearchParams({ course_id: courseId });
    if (topicId) qs.set("topic_id", topicId);
    if (studentId) qs.set("student_id", studentId);
    return api.get<LearningResource[]>(`/learning-resources?${qs}`);
  },
  listForStudent(courseId: string, topicId?: string) {
    const qs = new URLSearchParams({ course_id: courseId });
    if (topicId) qs.set("topic_id", topicId);
    return api.get<LearningResource[]>(`/learning-resources/student?${qs}`);
  },
  async upload(file: File, meta: UploadResourceMeta): Promise<LearningResource> {
    // 1. Ask backend for a signed upload URL + reserved resource id.
    const signed = await api.post<{
      signedUrl: string;
      token: string;
      path: string;
      resource_id: string;
    }>("/learning-resources/sign", {
      file_name: file.name,
      content_type: file.type || "application/octet-stream",
      size: file.size,
      course_id: meta.course_id,
      topic_id: meta.topic_id ?? null,
      student_id: meta.student_id ?? null,
    });

    // 2. PUT the file straight to Supabase Storage — bypasses Vercel.
    const { error } = await supabase.storage
      .from("uploads")
      .uploadToSignedUrl(signed.path, signed.token, file, {
        contentType: file.type || "application/octet-stream",
        upsert: true,
      });
    if (error) throw new Error(`Upload failed: ${error.message}`);

    // 3. Confirm with the API — inserts the DB row using the reserved id.
    return api.post<LearningResource>("/learning-resources/confirm", {
      resource_id: signed.resource_id,
      path: signed.path,
      file_name: file.name,
      file_type: file.type || "application/octet-stream",
      file_size_bytes: file.size,
      course_id: meta.course_id,
      topic_id: meta.topic_id ?? null,
      student_id: meta.student_id ?? null,
      title: meta.title,
      description: meta.description ?? null,
      visibility: meta.visibility ?? "teacher_only",
    });
  },
  patch(
    id: string,
    body: {
      title?: string;
      description?: string | null;
      visibility?: LearningResourceVisibility;
    }
  ) {
    return api.patch<LearningResource>(`/learning-resources/${id}`, body);
  },
  delete(id: string) {
    return api.delete<{ message: string }>(`/learning-resources/${id}`);
  },
};

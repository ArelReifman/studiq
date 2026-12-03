"use client";

import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";

interface ProfileResponse {
  id: string;
  full_name: string;
  email: string;
  role: "teacher" | "student";
}

/**
 * Self-service profile form. Used by both student and teacher.
 *
 * UX rules
 *  - The current-password field shows up only when the user actually edits
 *    email or new_password (avoids asking for it for a name-only change).
 *  - We don't pre-fill the password field with anything; empty = no change.
 *  - On success we update the local auth store so the sidebar name updates
 *    instantly.
 */
export function ProfileForm() {
  const t = useT();
  const qc = useQueryClient();
  const setAuth = useAuthStore((s) => s.setAuth);
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  const { data, isLoading } = useQuery<ProfileResponse>({
    queryKey: ["profile"],
    queryFn: () => api.get("/profile"),
  });

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [error, setError] = useState("");
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // Hydrate form once data arrives.
  useEffect(() => {
    if (!data) return;
    setFullName(data.full_name);
    setEmail(data.email);
  }, [data]);

  const nameChanged = data && fullName.trim() !== data.full_name;
  const emailChanged = data && email.trim().toLowerCase() !== data.email.toLowerCase();
  const passwordChanged = newPassword.length > 0;
  const sensitiveChange = !!(emailChanged || passwordChanged);
  const anyChange = nameChanged || emailChanged || passwordChanged;

  const mutation = useMutation({
    mutationFn: (payload: Record<string, string>) =>
      api.patch<{ message: string }>("/profile", payload),
    onSuccess: () => {
      setSavedAt(Date.now());
      setNewPassword("");
      setConfirmPassword("");
      setCurrentPassword("");
      qc.invalidateQueries({ queryKey: ["profile"] });
      // Teachers list students with profile info — refresh that view too so
      // a name/email change shows immediately on the teacher side.
      qc.invalidateQueries({ queryKey: ["students"] });

      // Update local auth store so the sidebar name & email refresh instantly.
      if (user && token) {
        setAuth(
          {
            ...user,
            full_name: nameChanged ? fullName.trim() : user.full_name,
            email: emailChanged ? email.trim().toLowerCase() : user.email,
          },
          token
        );
      }
    },
    onError: (err: Error) => {
      setError(err.message ?? t("error.updateProfile"));
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!anyChange) {
      setError(t("profile.nothingChanged"));
      return;
    }

    if (passwordChanged && newPassword !== confirmPassword) {
      setError(t("profile.passwordMismatch"));
      return;
    }

    const payload: Record<string, string> = {};
    if (nameChanged) payload["full_name"] = fullName.trim();
    if (emailChanged) payload["email"] = email.trim().toLowerCase();
    if (passwordChanged) payload["new_password"] = newPassword;
    if (sensitiveChange) payload["current_password"] = currentPassword;

    mutation.mutate(payload);
  }

  if (isLoading || !data) {
    return (
      <div className="py-10 text-center text-base text-ink-3">
        {t("common.loading")}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8 motion-safe:animate-rise">
        <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{t("profile.title")}</h1>
        <p className="mt-1 text-base text-ink-2">{t("profile.subtitle")}</p>
      </div>

      <div className="grid gap-4 md:grid-cols-[240px_1fr] md:items-start">
      {/* Who is signed in — read from the form's own fields, so it follows
          what the user types before saving. */}
      <div className="flex flex-col items-center gap-2 rounded-tile bg-white p-6 text-center shadow-hair">
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-brand-600 text-3xl font-semibold text-white">
          {fullName.trim().charAt(0)}
        </span>
        <div className="mt-1 text-lg font-semibold text-ink">{fullName}</div>
        <div dir="ltr" className="max-w-full truncate text-[13px] text-ink-3">{email}</div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-tile bg-white p-6 shadow-hair"
      >
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("profile.fullName")}
          </label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
            className="min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("profile.email")}
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("profile.newPassword")}
          </label>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            minLength={8}
            autoComplete="new-password"
            className="min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
          <p className="mt-1.5 text-[13px] text-ink-3">{t("profile.passwordHint")}</p>
        </div>

        {passwordChanged && (
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("profile.confirmPassword")}
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              autoComplete="new-password"
              className="min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
        )}

        {sensitiveChange && (
          <div className="border-t border-hair pt-4">
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("profile.currentPassword")}
            </label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
              autoComplete="current-password"
              className="min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            <p className="mt-1.5 text-[13px] text-ink-3">
              {t("profile.currentPasswordHint")}
            </p>
          </div>
        )}

        {error && (
          <p className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
            {error}
          </p>
        )}

        {savedAt && !error && (
          <p className="rounded-tile-sm bg-green-50 px-4 py-3 text-[15px] font-medium text-status-green-ink">
            {t("profile.saved")}
          </p>
        )}

        <button
          type="submit"
          disabled={mutation.isPending || !anyChange}
          className="min-h-11 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
        >
          {mutation.isPending ? t("profile.saving") : t("profile.save")}
        </button>
      </form>
      </div>
    </div>
  );
}

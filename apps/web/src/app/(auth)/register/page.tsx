"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { Logo } from "@/components/brand/logo";
import { AlreadySignedIn, useSignedInUser } from "@/components/auth/already-signed-in";
import { ChevronDown } from "lucide-react";

interface InviteInfo {
  token: string;
  full_name: string;
  grade_level: string | null;
}

interface PublicCourse {
  id: string;
  name: string;
}

export default function RegisterPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("token");
  // Two flavors of this page:
  //   ?token=...   → student joining via teacher's invite link (auto-approved)
  //   otherwise    → student self-registration (lands as pending); old
  //                  links with ?role=student keep working
  // There is no teacher signup: the API refuses role "teacher", since
  // Studiq has a single teacher (see POST /auth/register).
  const hasInvite = !!inviteToken;
  const isStudentSelfSignup = !inviteToken;
  const setAuth = useAuthStore((s) => s.setAuth);
  // Registering signs the new account in, which would switch every open tab
  // of someone already signed in here. Same choice as on the login page.
  const signedIn = useSignedInUser();
  const signingIn = useRef(false);
  const t = useT();

  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [courses, setCourses] = useState<PublicCourse[]>([]);
  const [form, setForm] = useState({
    full_name: "",
    email: "",
    password: "",
    signup_note: "",
    signup_course_id: "",
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Self-signup students see a course picker so the teacher knows what
  // they're studying for and the learning map can populate immediately
  // after approval. Skipped for invited students (the teacher already
  // knows what they're enrolling them in).
  useEffect(() => {
    if (!isStudentSelfSignup) return;
    api
      .get<PublicCourse[]>("/auth/courses")
      .then(setCourses)
      .catch(() => setCourses([]));
  }, [isStudentSelfSignup]);

  useEffect(() => {
    if (!inviteToken) return;
    (async () => {
      try {
        const data = await api.get<InviteInfo>(`/auth/invite/${inviteToken}`);
        setInvite(data);
        setForm((p) => ({ ...p, full_name: data.full_name }));
      } catch (err: any) {
        setInviteError(err.message ?? t("error.invalidInvite"));
      }
    })();
  }, [inviteToken]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      await api.post("/auth/register", {
        full_name: form.full_name,
        email: form.email,
        password: form.password,
        role: "student",
        teacher_invite_token: inviteToken ?? undefined,
        signup_note: isStudentSelfSignup && form.signup_note ? form.signup_note : undefined,
        signup_course_id:
          isStudentSelfSignup && form.signup_course_id
            ? form.signup_course_id
            : undefined,
      });

      const loginData = await api.post<{
        access_token: string;
        user: {
          id: string;
          email: string;
          role: "teacher" | "student";
          full_name: string;
          status?: "pending" | "approved" | "rejected";
        };
      }>("/auth/login", { email: form.email, password: form.password });

      signingIn.current = true;
      setAuth(loginData.user, loginData.access_token);

      // Self-registered student → waiting room. Otherwise → dashboard.
      if (loginData.user.status === "pending") {
        router.push("/auth/pending");
        return;
      }

      router.push(
        loginData.user.role === "teacher"
          ? "/teacher/dashboard"
          : "/student/map"
      );
    } catch (err: any) {
      setError(err.message ?? t("error.registrationFailed"));
    } finally {
      setLoading(false);
    }
  }

  if (signedIn && !signingIn.current) {
    return <AlreadySignedIn name={signedIn.full_name} />;
  }

  if (hasInvite && inviteError) {
    return (
      <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6 text-center">
        <div className="absolute top-4 end-4">
          <LanguageToggle />
        </div>
        <h1 className="mb-2 text-[28px] font-bold leading-tight text-ink">{t("register.title")}</h1>
        <p className="mb-2 font-medium text-status-red-ink">{t("register.inviteInvalid")}</p>
        <p className="text-[15px] text-ink-2">{inviteError}</p>
        <Link
          href="/login"
          className="mt-4 inline-flex min-h-11 items-center text-[15px] font-medium text-brand-700 hover:underline"
        >
          {t("register.goToLogin")}
        </Link>
      </div>
    );
  }

  // Only show the "loading invite" splash when we're actually fetching one.
  // Self-signup students (?role=student, no token) skip this entirely.
  if (hasInvite && !invite) {
    return (
      <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6 text-center">
        <h1 className="mb-2 text-[28px] font-bold leading-tight text-ink">{t("register.title")}</h1>
        <p className="text-ink-2">{t("register.loadingInvite")}</p>
      </div>
    );
  }

  return (
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6">
      <div className="absolute top-4 end-4">
        <LanguageToggle />
      </div>
      <div className="mb-6 flex flex-col items-center text-center">
        <Logo size={44} className="mb-3" />
        <h1 className="text-[34px] font-bold leading-tight text-ink">{t("register.title")}</h1>
        <p className="mt-1 text-base text-ink-2">
          {t("register.studentSetup")}
        </p>
      </div>

      {hasInvite && invite && (
        <div className="mb-4 rounded-tile-sm bg-brand-50 px-4 py-3 text-[15px] text-brand-700">
          {t("register.welcomeStudent", { name: invite.full_name })}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("register.fullName")}
          </label>
          <input
            type="text"
            name="full_name"
            value={form.full_name}
            onChange={handleChange}
            required
            className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("common.email")}
          </label>
          <input
            type="email"
            name="email"
            value={form.email}
            onChange={handleChange}
            required
            className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("common.password")}
          </label>
          <input
            type="password"
            name="password"
            value={form.password}
            onChange={handleChange}
            required
            minLength={8}
            className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
          <p className="mt-1.5 text-[13px] text-ink-3">{t("register.password8")}</p>
        </div>

        {isStudentSelfSignup && courses.length > 0 && (
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("register.courseLabel")}
            </label>
            <div className="relative">
              <select
                name="signup_course_id"
                value={form.signup_course_id}
                onChange={(e) =>
                  setForm((p) => ({ ...p, signup_course_id: e.target.value }))
                }
                className="min-h-11 w-full appearance-none rounded-field border-0 bg-fill pe-11 ps-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="">{t("register.coursePlaceholder")}</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
              />
            </div>
            <p className="mt-1.5 text-[13px] text-ink-3">
              {t("register.courseHint")}
            </p>
          </div>
        )}

        {isStudentSelfSignup && (
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("register.signupNote")}
            </label>
            <textarea
              name="signup_note"
              value={form.signup_note}
              onChange={(e) => setForm((p) => ({ ...p, signup_note: e.target.value }))}
              rows={3}
              maxLength={500}
              placeholder={t("register.signupNotePlaceholder")}
              className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none py-3"
            />
          </div>
        )}

        {error && (
          <p className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
        >
          {loading ? t("register.creatingAccount") : t("register.createAccount")}
        </button>
      </form>

    </div>
  );
}

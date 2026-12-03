"use client";

import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  Copy,
  Loader2,
  Plus,
  Search,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface StudentRow {
  id: string;
  full_name: string;
  email: string;
  grade_level: string | null;
  unreviewed_difficulties: number;
  courses: string[];
}

export default function StudentsPage() {
  const t = useT();
  const qc = useQueryClient();

  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState("");
  const [inviteGrade, setInviteGrade] = useState("");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState("");
  const [gradeFilter, setGradeFilter] = useState("");
  const [courseFilter, setCourseFilter] = useState("");

  const { data: students = [], isLoading } = useQuery<StudentRow[]>({
    queryKey: ["students"],
    queryFn: () => api.get("/students"),
  });

  const gradeOptions = useMemo(
    () =>
      Array.from(
        new Set(students.map((s) => s.grade_level).filter((g): g is string => !!g))
      ).sort(),
    [students]
  );

  const courseOptions = useMemo(
    () => Array.from(new Set(students.flatMap((s) => s.courses))).sort(),
    [students]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students
      .filter((s) =>
        q
          ? s.full_name.toLowerCase().includes(q) ||
            s.email.toLowerCase().includes(q) ||
            s.courses.some((c) => c.toLowerCase().includes(q))
          : true
      )
      .filter((s) => (gradeFilter ? s.grade_level === gradeFilter : true))
      .filter((s) => (courseFilter ? s.courses.includes(courseFilter) : true));
  }, [students, search, gradeFilter, courseFilter]);

  const inviteMutation = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () =>
      api.post<{ invite_url: string }>("/students/invite", {
        full_name: inviteName.trim(),
        grade_level: inviteGrade.trim() || undefined,
      }),
    onSuccess: (data) => {
      setInviteLink(data.invite_url);
      setInviteName("");
      setInviteGrade("");
      qc.invalidateQueries({ queryKey: ["students"] });
    },
  });

  function copyLink() {
    if (!inviteLink) return;
    navigator.clipboard.writeText(inviteLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const needsAttention = filtered.filter((s) => s.unreviewed_difficulties > 0);
  const rest = filtered.filter((s) => s.unreviewed_difficulties === 0);

  return (
    <div className="space-y-4">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 motion-safe:animate-rise">
        <div>
          <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">
            {t("teacher.students")}
          </h1>
          {students.length > 0 && (
            <p className="mt-1 text-base text-ink-2">
              {students.length === 1
                ? t("teacher.studentCount", { count: 1 })
                : t("teacher.studentCountPlural", {
                    count: students.length,
                  })}
            </p>
          )}
        </div>
        <button
          onClick={() => {
            setShowInvite((v) => !v);
            setInviteLink(null);
          }}
          className={primaryBtn}
        >
          <Plus size={18} />
          {t("teacher.inviteStudent")}
        </button>
      </div>

      {/* Invite form */}
      {showInvite && (
        <Tile>
          <h2 className="mb-3 text-lg font-semibold text-ink">
            {t("teacher.inviteTitle")}
          </h2>

          {inviteLink ? (
            <div className="space-y-3">
              <p className="rounded-tile-sm bg-green-50 px-4 py-3 text-[15px] font-medium text-status-green-ink">
                {t("teacher.inviteCreated", { name: inviteName || "…" })}
              </p>
              <div className="flex gap-2">
                <input
                  readOnly
                  value={inviteLink}
                  dir="ltr"
                  className={cn(field, "min-w-0 flex-1 truncate text-[15px]")}
                />
                <button
                  onClick={copyLink}
                  className={cn(
                    secondaryBtn,
                    copied && "border-transparent bg-green-50 text-status-green-ink"
                  )}
                >
                  <Copy size={16} />
                  {copied ? t("common.copied") : t("common.copy")}
                </button>
              </div>
              <button
                onClick={() => {
                  setInviteLink(null);
                  setShowInvite(false);
                }}
                className="min-h-11 rounded-full px-3 text-[15px] font-medium text-ink-2 hover:bg-fill hover:text-ink"
              >
                {t("common.close")}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                placeholder={t("common.fullName")}
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                className={cn(field, "flex-1")}
              />
              <input
                type="text"
                placeholder={t("teacher.gradeLevelOptional")}
                value={inviteGrade}
                onChange={(e) => setInviteGrade(e.target.value)}
                className={cn(field, "sm:w-56")}
              />
              <button
                disabled={!inviteName.trim() || inviteMutation.isPending}
                onClick={() => inviteMutation.mutate()}
                className={cn(secondaryBtn, "disabled:cursor-not-allowed disabled:opacity-50")}
              >
                {inviteMutation.isPending ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : null}
                {t("teacher.createInvite")}
              </button>
            </div>
          )}
        </Tile>
      )}

      {students.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search
              size={17}
              className="absolute start-4 top-1/2 -translate-y-1/2 text-ink-3"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("teacher.searchStudents")}
              className="min-h-12 w-full rounded-full border-0 bg-white pe-4 ps-11 text-base text-ink shadow-hair placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          {courseOptions.length > 0 && (
            <div className="relative">
              <select
                value={courseFilter}
                onChange={(e) => setCourseFilter(e.target.value)}
                className={selectPill}
              >
                <option value="">{t("teacher.allCourses")}</option>
                {courseOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
              />
            </div>
          )}
          {gradeOptions.length > 0 && (
            <div className="relative">
              <select
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value)}
                className={selectPill}
              >
                <option value="">{t("teacher.allGrades")}</option>
                {gradeOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
              />
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <p className="text-base text-ink-3">{t("common.loading")}</p>
      ) : students.length === 0 ? (
        <Tile variant="soft" className="items-center py-14 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-brand-600">
            <Users size={22} />
          </div>
          <p className="text-base text-ink-2">{t("teacher.noStudents")}</p>
        </Tile>
      ) : filtered.length === 0 ? (
        <Tile className="items-center py-14 text-center">
          <p className="text-base text-ink-2">{t("teacher.noStudentsMatch")}</p>
        </Tile>
      ) : (
        <div className="space-y-4">
          {/* Needs attention first */}
          {needsAttention.length > 0 && (
            <Tile>
              <h2 className="mb-1 flex items-center gap-2 text-[13px] font-semibold text-ink-2">
                <span className="h-2 w-2 rounded-full bg-[#d70015]" aria-hidden="true" />
                {t("teacher.needsAttention")}
              </h2>
              {needsAttention.map((s) => (
                <StudentCard key={s.id} student={s} />
              ))}
            </Tile>
          )}

          {rest.length > 0 && (
            <Tile>
              {needsAttention.length > 0 && (
                <h2 className="mb-1 text-[13px] font-semibold text-ink-2">
                  {t("teacher.allStudents")}
                </h2>
              )}
              {rest.map((s) => (
                <StudentCard key={s.id} student={s} />
              ))}
            </Tile>
          )}
        </div>
      )}
    </div>
  );
}

const primaryBtn =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none";
const secondaryBtn =
  "inline-flex min-h-11 flex-shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-base font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none";
const field =
  "min-h-11 rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500";
const selectPill =
  "min-h-12 w-full appearance-none rounded-full border-0 bg-white pe-11 ps-5 text-[15px] font-medium text-ink shadow-hair focus:outline-none focus:ring-2 focus:ring-brand-500";

function StudentCard({ student }: { student: StudentRow }) {
  const t = useT();
  return (
    <Link
      href={`/teacher/students/${student.id}`}
      className="group -mx-2 flex min-h-16 items-center gap-3 rounded-xl border-b border-hair px-2 py-3 transition-colors duration-150 ease-soft last:border-b-0 hover:bg-fill"
    >
      <span
        className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-fill text-[15px] font-semibold text-ink-2"
        aria-hidden="true"
      >
        {student.full_name.trim().charAt(0)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-base font-semibold text-ink">{student.full_name}</p>
        <p className="mt-0.5 truncate text-[13px] text-ink-3">
          {student.grade_level ? `${student.grade_level} · ` : ""}
          {student.email}
          {student.courses.length > 0 ? ` · ${student.courses.join(", ")}` : ""}
        </p>
      </div>
      {student.unreviewed_difficulties > 0 && (
        <span className="inline-flex flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-red-50 px-2.5 py-0.5 text-[13px] font-semibold text-status-red-ink">
          <AlertTriangle size={13} />
          {t("teacher.unreviewedDifficulties", {
            count: student.unreviewed_difficulties,
          })}
        </span>
      )}
      <ChevronLeft
        size={18}
        className="flex-shrink-0 text-ink-3 transition-colors group-hover:text-ink-2 ltr:rotate-180"
      />
    </Link>
  );
}

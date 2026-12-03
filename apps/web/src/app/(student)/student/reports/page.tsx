"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatPercent } from "@/lib/utils";
import type { StudentReport } from "@studiq/types";
import { useT } from "@/i18n";

export default function StudentReportsPage() {
  const t = useT();
  const { data: reports = [], isLoading } = useQuery<StudentReport[]>({
    queryKey: ["reports"],
    queryFn: () => api.get("/reports"),
  });

  if (isLoading) return <div className="text-base text-ink-3">{t("common.loading")}</div>;

  return (
    <div>
      <h1 className="mb-8 text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">{t("reports.myProgress")}</h1>

      {reports.length === 0 ? (
        <Tile>
          <p className="text-base text-ink-2">
            {t("reports.empty")}
          </p>
        </Tile>
      ) : (
        <div className="space-y-4">
          {reports.map((report) => (
            <Tile key={report.id}>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="neutral">
                    {formatDate(report.period_start)} — {formatDate(report.period_end)}
                  </Badge>
                  {report.completion_rate && (
                    <Badge
                      variant={
                        Number(report.completion_rate) >= 0.7 ? "success" : "warning"
                      }
                    >
                      {formatPercent(report.completion_rate)} {t("reports.completion")}
                    </Badge>
                  )}
                </div>
                {report.difficulty_count !== null && (
                  <span className="text-[13px] text-ink-3">
                    {report.difficulty_count} {t("reports.difficulties")}
                  </span>
                )}
              </div>

              {/* A report with no topics to improve or maintain gets one quiet
                  line instead of an empty card. */}
              {!report.student_recommendations ||
              report.student_recommendations.improve.length +
                report.student_recommendations.maintain.length === 0 ? (
                <p dir="rtl" lang="he" className="text-base text-ink-2">
                  {t("reports.noRecommendations")}
                </p>
              ) : (
                <div dir="rtl" lang="he" className="grid gap-3 text-base text-ink sm:grid-cols-2">
                  {report.student_recommendations.improve.length > 0 && (
                    <div className="rounded-tile-sm bg-amber-50 p-4">
                      <p className="mb-1 text-[13px] font-semibold text-status-amber-ink">{t("reports.improve")}</p>
                      <ul className="list-disc space-y-0.5 ps-4">
                        {report.student_recommendations.improve.map((topic, i) => (
                          <li key={i}>{topic}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {report.student_recommendations.maintain.length > 0 && (
                    <div className="rounded-tile-sm bg-green-50 p-4">
                      <p className="mb-1 text-[13px] font-semibold text-status-green-ink">{t("reports.maintain")}</p>
                      <ul className="list-disc space-y-0.5 ps-4">
                        {report.student_recommendations.maintain.map((topic, i) => (
                          <li key={i}>{topic}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </Tile>
          ))}
        </div>
      )}
    </div>
  );
}

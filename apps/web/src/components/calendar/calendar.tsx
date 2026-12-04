"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT, useLocaleStore } from "@/i18n";

const HEBREW_MONTHS = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
];

const ENGLISH_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const HEBREW_DOW = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];
const ENGLISH_DOW = ["S", "M", "T", "W", "T", "F", "S"];

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayYmd(): string {
  return ymd(new Date());
}

export interface CalendarProps {
  /** ISO date strings (YYYY-MM-DD) that should be highlighted as having something */
  activeDates: Set<string>;
  /** Optional: dates that have a confirmed/approved booking — get a green dot */
  bookedDates?: Set<string>;
  /** Currently selected date (YYYY-MM-DD) */
  selectedDate?: string;
  onSelectDate: (date: string) => void;
  /** When true, past dates are clickable too (for teacher view of past). Default: false. */
  allowPast?: boolean;
}

export function Calendar({
  activeDates,
  bookedDates,
  selectedDate,
  onSelectDate,
  allowPast = false,
}: CalendarProps) {
  const t = useT();
  // Drive month / DOW labels from the global locale so the calendar follows
  // the rest of the UI when the user toggles language.
  const locale = useLocaleStore((s) => s.locale);
  const today = todayYmd();
  const [cursor, setCursor] = useState<Date>(() => {
    const d = selectedDate ? new Date(selectedDate + "T00:00:00") : new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const months = locale === "he" ? HEBREW_MONTHS : ENGLISH_MONTHS;
  const dow = locale === "he" ? HEBREW_DOW : ENGLISH_DOW;

  const cells = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const out: { date: string | null; day: number | null }[] = [];
    for (let i = 0; i < firstDay; i++) out.push({ date: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${year}-${pad(month + 1)}-${pad(d)}`;
      out.push({ date, day: d });
    }
    while (out.length % 7 !== 0) out.push({ date: null, day: null });
    return out;
  }, [cursor]);

  function shiftMonth(delta: number) {
    setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1));
  }

  return (
    <div className="w-full">
      {/* Header */}
      <div className="mb-3 flex items-center justify-between">
        <button
          onClick={() => shiftMonth(-1)}
          className="flex h-11 w-11 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-fill hover:text-ink"
          aria-label={t("common.previousMonth")}
        >
          <ChevronLeft size={18} className="rtl:rotate-180" />
        </button>
        <div className="text-[17px] font-semibold text-ink">
          {months[cursor.getMonth()]} {cursor.getFullYear()}
        </div>
        <button
          onClick={() => shiftMonth(1)}
          className="flex h-11 w-11 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-fill hover:text-ink"
          aria-label={t("common.nextMonth")}
        >
          <ChevronRight size={18} className="rtl:rotate-180" />
        </button>
      </div>

      {/* Day-of-week header */}
      <div
        className={cn(
          "mb-1 grid grid-cols-7 gap-1 text-[13px] font-semibold text-ink-3",
          locale === "he" ? "rtl" : "ltr"
        )}
      >
        {dow.map((d, i) => (
          <div key={i} className="text-center py-1">
            {d}
          </div>
        ))}
      </div>

      {/* Cells */}
      <div
        className={cn(
          "grid grid-cols-7 gap-1",
          locale === "he" ? "rtl" : "ltr"
        )}
      >
        {cells.map((c, i) => {
          if (!c.date) {
            return <div key={i} className="aspect-square" />;
          }
          const isPast = !allowPast && c.date < today;
          const isToday = c.date === today;
          const isSelected = c.date === selectedDate;
          const isActive = activeDates.has(c.date);
          const isBooked = bookedDates?.has(c.date) ?? false;
          const clickable = !isPast;

          return (
            <button
              key={i}
              type="button"
              onClick={() => clickable && onSelectDate(c.date!)}
              disabled={!clickable}
              className={cn(
                "relative flex aspect-square min-h-10 items-center justify-center rounded-full text-[15px] font-medium tabular-nums transition-[transform,background-color] duration-150 ease-soft active:scale-95 motion-reduce:transform-none",
                isSelected && "bg-brand-600 font-semibold text-white",
                !isSelected && isActive && "bg-brand-50 font-semibold text-brand-700 hover:bg-brand-100",
                !isSelected && !isActive && !isPast && "text-ink hover:bg-fill",
                isPast && "cursor-not-allowed text-ink-3/50 active:scale-100",
                isToday && !isSelected && "ring-[1.5px] ring-brand-600"
              )}
            >
              {c.day}
              {isBooked && (
                <span
                  className={cn(
                    "absolute bottom-1 w-1.5 h-1.5 rounded-full",
                    isSelected ? "bg-white" : "bg-green-500"
                  )}
                  aria-hidden
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────

export interface TimeSlot {
  id: string;
  start_time: string;
  end_time: string;
}

export interface TimeSlotGridProps {
  date: string;
  slots: TimeSlot[];
  /** Set of slot IDs currently selected (multi-select). */
  selectedSlotIds?: Set<string>;
  onSelectSlot: (slot: TimeSlot) => void;
  /** Optional remove handler — if provided, each slot shows an X. */
  onRemoveSlot?: (slot: TimeSlot) => void;
  emptyLabel?: string;
}

export function TimeSlotGrid({
  date,
  slots,
  selectedSlotIds,
  onSelectSlot,
  onRemoveSlot,
  emptyLabel,
}: TimeSlotGridProps) {
  const t = useT();
  const formatted = formatDateLabel(date, t("common.todayLabel"));

  return (
    <div>
      <div className="mb-4 text-center">
        <h3 className="text-lg font-semibold tabular-nums text-ink">{formatted}</h3>
        <p className="mt-0.5 text-[13px] text-ink-3">{t("booking.pickTime")}</p>
      </div>

      {slots.length === 0 ? (
        <p className="py-6 text-center text-base text-ink-3">
          {emptyLabel ?? t("booking.noSlotsForDate")}
        </p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
          {/* Columns follow the width the grid actually has (a half-width
              tile on desktop, the full screen on a phone), so a pill never
              gets narrower than its time plus the remove button. */}
          {slots.map((slot) => (
            <div
              key={slot.id}
              className={cn(
                "flex min-h-11 items-center overflow-hidden rounded-xl transition-colors duration-150 ease-soft",
                selectedSlotIds?.has(slot.id) ? "bg-brand-600 text-white" : "bg-fill text-ink"
              )}
            >
              <button
                type="button"
                onClick={() => onSelectSlot(slot)}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-center ps-3 text-[15px] font-semibold tabular-nums"
              >
                {slot.start_time}
              </button>
              {onRemoveSlot && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveSlot(slot);
                  }}
                  className="flex h-11 w-10 flex-shrink-0 items-center justify-center text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink focus-visible:bg-red-50 focus-visible:text-status-red-ink"
                  aria-label={t("common.remove")}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatDateLabel(date: string, todayLabel: string): string {
  const d = new Date(date + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const isToday = ymd(today) === date;
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  const yy = d.getFullYear();
  return isToday ? `${dd}/${mm}/${yy} (${todayLabel})` : `${dd}/${mm}/${yy}`;
}

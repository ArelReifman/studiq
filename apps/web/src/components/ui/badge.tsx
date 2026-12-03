import { cn } from "@/lib/utils";

type BadgeVariant = "default" | "success" | "danger" | "warning" | "neutral";

// Soft status pills. Words use the darker status inks so they read at
// 4.5:1 or better; the pale fills carry the hue.
const variants: Record<BadgeVariant, string> = {
  default: "bg-brand-50 text-brand-700",
  success: "bg-green-50 text-status-green-ink",
  danger: "bg-red-50 text-status-red-ink",
  warning: "bg-amber-50 text-status-amber-ink",
  neutral: "bg-fill text-ink-2",
};

export function Badge({
  children,
  variant = "default",
  className,
}: {
  children: React.ReactNode;
  variant?: BadgeVariant;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-semibold",
        variants[variant],
        className
      )}
    >
      {children}
    </span>
  );
}

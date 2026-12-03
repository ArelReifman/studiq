import Link from "next/link";
import { cn } from "@/lib/utils";

type TileVariant = "default" | "hero" | "soft";

// The one card recipe of the new design: white, a 1px hairline, no shadow at
// rest. "hero" is the large calm-indigo tile (one per screen); "soft" is the
// pale accent tile. Screens move from <Card> to <Tile> one at a time, so
// <Card> stays as it is until the last screen has moved.
const variantStyles: Record<TileVariant, string> = {
  default: "bg-white shadow-hair",
  hero: "bg-hero text-white",
  soft: "bg-brand-50",
};

const base = "relative flex flex-col rounded-tile p-6 max-sm:p-5";

// A tile that leads somewhere lifts 2px on hover and presses down on tap.
// A tile without a link never moves.
const interactive = cn(
  "transition-[transform,box-shadow] duration-[120ms] ease-soft",
  "hover:-translate-y-0.5 hover:shadow-lift hover:duration-150",
  "active:translate-y-px active:scale-[.985] active:duration-[90ms]",
  "motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:transform-none",
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
);

export function Tile({
  children,
  className,
  variant = "default",
  href,
}: {
  children: React.ReactNode;
  className?: string;
  variant?: TileVariant;
  href?: string;
}) {
  const classes = cn(base, variantStyles[variant], href && interactive, className);
  if (href) {
    return (
      <Link href={href} className={classes}>
        {children}
      </Link>
    );
  }
  return <div className={classes}>{children}</div>;
}

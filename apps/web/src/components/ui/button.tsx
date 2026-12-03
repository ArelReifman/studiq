import { cn } from "@/lib/utils";

type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
type ButtonSize = "sm" | "md" | "lg";

// One button pair across the app: a filled primary for the screen's main
// action, and a quiet secondary (fill + ink outline) for everything else.
const variantStyles: Record<ButtonVariant, string> = {
  primary: "bg-brand-600 text-white hover:bg-brand-700",
  secondary: "bg-fill text-ink border border-hair-strong hover:bg-gray-200",
  danger: "bg-red-600 text-white hover:bg-red-700",
  ghost: "text-ink-2 hover:bg-fill",
};

// Every size is a 44px target; the size only changes the side padding.
const sizeStyles: Record<ButtonSize, string> = {
  sm: "px-[18px] text-base",
  md: "px-6 text-base",
  lg: "px-7 text-base",
};

export function Button({
  children,
  variant = "primary",
  size = "md",
  className,
  disabled,
  onClick,
  type = "button",
}: {
  children: React.ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  type?: "button" | "submit" | "reset";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-full font-medium",
        // Press feedback on pointer-down: 1px down and a touch smaller, 90ms.
        "transition-[transform,background-color] duration-150 ease-soft",
        "active:translate-y-px active:scale-[.985] active:duration-[90ms]",
        "motion-reduce:transition-none motion-reduce:active:transform-none",
        "disabled:cursor-not-allowed disabled:opacity-50 disabled:active:transform-none",
        variantStyles[variant],
        sizeStyles[size],
        className
      )}
    >
      {children}
    </button>
  );
}

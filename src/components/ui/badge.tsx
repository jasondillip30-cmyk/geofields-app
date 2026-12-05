import { cn } from "@/lib/utils";

interface BadgeProps {
  children: string;
  tone?: "blue" | "green" | "amber" | "red" | "slate";
}

const toneStyles: Record<NonNullable<BadgeProps["tone"]>, string> = {
  // status pills: soft fill, no border; status colours are functional (green / amber / red), the neutral pills are grey.
  blue: "bg-clear-page text-clear-text",
  green: "bg-[#34c759]/15 text-[#248a3d]",
  amber: "bg-[#ff9f0a]/15 text-[#b25000]",
  red: "bg-[#ff3b30]/12 text-[#d70015]",
  slate: "bg-clear-page text-clear-muted"
};

export function Badge({ children, tone = "slate" }: BadgeProps) {
  return (
    <span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-semibold tracking-wide", toneStyles[tone])}>
      {children}
    </span>
  );
}

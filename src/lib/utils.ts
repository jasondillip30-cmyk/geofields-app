import { clsx, type ClassValue } from "clsx";

import { HIDDEN_PAY, isHiddenPay } from "@/lib/pay-visibility";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export function formatCurrency(amount: number | string | null | undefined) {
  if (isHiddenPay(amount)) return HIDDEN_PAY;
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return typeof amount === "string" && amount ? amount : "—";
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(amount);
}

const stripCurrencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  compactDisplay: "short",
  maximumFractionDigits: 1,
});

export function formatStripCurrency(amount: number): { value: string; fullValue: string } {
  const fullValue = formatCurrency(amount);
  const value = Number.isFinite(amount) && Math.abs(amount) >= 1_000_000
    ? stripCurrencyFormatter.format(amount)
    : fullValue;
  return { value, fullValue };
}

export function formatNumber(value: number | string | null | undefined) {
  if (isHiddenPay(value)) return HIDDEN_PAY;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return typeof value === "string" && value ? value : "—";
  }
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatPercent(value: number | string | null | undefined) {
  if (isHiddenPay(value)) return HIDDEN_PAY;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return typeof value === "string" && value ? value : "—";
  }
  return `${value.toFixed(1)}%`;
}

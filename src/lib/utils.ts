import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function newIdempotencyKey(prefix = "ui"): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function fmtDate(d?: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function fmtNumber(n?: number | null): string {
  return n == null ? "—" : new Intl.NumberFormat("en-IN").format(n);
}

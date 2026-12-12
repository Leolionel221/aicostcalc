import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Context window for display: "922K", "1M", "1.05M".
 * `toFixed(0)}K` rendered a 1M window as "1000K", which reads as a mistake.
 */
export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
  return `${Math.round(tokens / 1000)}K`;
}

/** Unlike a rounded example cost, a published token rate must retain sub-cent digits. */
export function formatRate(rate: number): string {
  return rate.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 10,
    useGrouping: false,
  });
}

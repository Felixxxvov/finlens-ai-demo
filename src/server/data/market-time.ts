import type { DateOnly } from "@/contracts/dto";

export const DAY_IN_MS = 86_400_000;
const CHINA_OFFSET_MS = 8 * 3_600_000;

export function chinaMidnight(day: DateOnly) {
  return Date.parse(`${day}T00:00:00+08:00`);
}

export function chinaDate(millis: number): DateOnly {
  return new Date(millis + CHINA_OFFSET_MS).toISOString().slice(0, 10);
}

import Decimal from "decimal.js";
import { DecimalSchema } from "./dto";

export const FINANCE_PRECISION = 50;
export const COMPARISON_PLACES = 12;
export const DISPLAY_PLACES = 2;
export const FinanceDecimal = Decimal.clone({
  precision: FINANCE_PRECISION,
  rounding: Decimal.ROUND_HALF_EVEN,
});

const plainInput = /^[+-]?\d+(?:\.\d+)?$/;
const sourceInput = /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?[0-9]{1,3})?$/;

export function toCanonicalDecimal(value: Decimal): string {
  if (!value.isFinite() || value.abs().gte("1e86") || value.decimalPlaces() > 84) {
    throw new RangeError("Decimal outside the v1 wire range");
  }
  return DecimalSchema.parse(value.isZero() ? "0" : value.toFixed());
}

export function normalizeDecimalInput(text: string): string {
  if (text.length > 100 || !plainInput.test(text)) {
    throw new RangeError("Expected plain decimal input");
  }
  return toCanonicalDecimal(new FinanceDecimal(text));
}

export function normalizeSourceDecimal(text: string): string {
  if (text.length > 100 || !sourceInput.test(text)) {
    throw new RangeError("Expected numeric source input");
  }
  return toCanonicalDecimal(new FinanceDecimal(text));
}

export function isCanonicalThreshold(value: string): boolean {
  if (!DecimalSchema.safeParse(value).success) return false;
  const decimal = new FinanceDecimal(value);
  return decimal.abs().lt("1e20") && decimal.decimalPlaces() <= COMPARISON_PLACES;
}

export type ComparisonDomain = {
  min: string | null;
  max: string | null;
  minInclusive: boolean;
  maxInclusive: boolean;
};

// Check applicability using original values before calling this function.
export function toComparisonValue(value: string, domain?: ComparisonDomain): string {
  const raw = new FinanceDecimal(DecimalSchema.parse(value));
  const rounded = raw.toDecimalPlaces(COMPARISON_PLACES, FinanceDecimal.ROUND_HALF_EVEN);
  const tick = new FinanceDecimal("0.000000000001");
  if (domain?.min !== null && domain?.min !== undefined && !domain.minInclusive &&
      raw.gt(domain.min) && rounded.eq(domain.min)) {
    return toCanonicalDecimal(rounded.plus(tick));
  }
  if (domain?.max !== null && domain?.max !== undefined && !domain.maxInclusive &&
      raw.lt(domain.max) && rounded.eq(domain.max)) {
    return toCanonicalDecimal(rounded.minus(tick));
  }
  return toCanonicalDecimal(rounded);
}

export function formatDisplayValue(value: string, places = DISPLAY_PLACES): string {
  if (!Number.isInteger(places) || places < 0 || places > 8) {
    throw new RangeError("Invalid display precision");
  }
  const rounded = new FinanceDecimal(DecimalSchema.parse(value))
    .toDecimalPlaces(places, FinanceDecimal.ROUND_HALF_UP);
  return rounded.toFixed(places);
}

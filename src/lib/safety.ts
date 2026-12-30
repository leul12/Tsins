const warningPattern = /\b(bleed(?:ing|s)?|severe(?:\s+\w+){0,2}\s+pain|severe headache|blurred vision|reduced fetal movements?|decreased fetal movements?|convulsions?|seizures?|fluid leak(?:ing|age)?|difficulty breathing)\b/i;

// Severe-range blood pressure, which needs same-day care whatever the symptoms.
const URGENT_SYSTOLIC = 160;
const URGENT_DIASTOLIC = 110;

export function hasWarningSign(primary: string, secondary = "", selected: string[] = []): boolean {
  return selected.length > 0 || warningPattern.test(primary) || warningPattern.test(secondary);
}

export function isUrgentBloodPressure(systolic: string, diastolic = ""): boolean {
  return Number(systolic) >= URGENT_SYSTOLIC || Number(diastolic) >= URGENT_DIASTOLIC;
}

/** Reads a typed measurement, accepting a decimal comma. Null when it is not a sensible number. */
export function parseMeasurement(value: string, min: number, max: number): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const number = Number(normalized);
  return number >= min && number <= max ? number : null;
}

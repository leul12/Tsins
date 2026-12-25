const warningPattern = /\b(bleed(?:ing|s)?|severe(?:\s+\w+){0,2}\s+pain|severe headache|blurred vision|reduced fetal movements?|decreased fetal movements?)\b/i;

export function hasWarningSign(primary: string, secondary = "", selected: string[] = []): boolean {
  return selected.length > 0 || warningPattern.test(primary) || warningPattern.test(secondary);
}

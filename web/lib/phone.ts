/**
 * Phone normalization to E.164 — pure, no server imports, so both the browser
 * (Firebase phone login) and server routes can share one definition.
 */

/** Accepts "+<countrycode><number>" or bare 10-digit Indian mobiles (→ +91). */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  return null;
}

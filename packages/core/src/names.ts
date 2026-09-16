/**
 * Normalisers for the free-text fields on gliding.app flight records. Shared by sync (joins),
 * API (filters) and web (search) so a value normalises the same way everywhere.
 */

/**
 * Uppercase, whitespace around hyphens removed, remaining whitespace → hyphen.
 * "G VENC" → "G-VENC", "G - CFWB" → "G-CFWB", "gcfwb" → "G-CFWB".
 * Non-UK and short forms (BGA numbers, trigraphs like "LRT") pass through uppercased.
 */
export function normaliseRegistration(raw: string | null | undefined): string {
  let s = (raw ?? '').toUpperCase().trim();
  s = s.replace(/\s*-\s*/g, '-').replace(/\s+/g, '-');
  if (/^G[A-Z]{4}$/.test(s)) s = `G-${s.slice(1)}`;
  return s;
}

/**
 * Lowercase ASCII with diacritics stripped and punctuation collapsed to spaces, for matching
 * person names: "  Renée  O'Brien-Smith " → "renee o'brien-smith".
 */
export function normaliseName(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercase alphanumerics only, for matching free-text aircraft types: "AS - K13" → "ask13". */
export function normaliseType(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

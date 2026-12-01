/** Inclusive UTF-16 code unit ranges that are stripped from untrusted text. */
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x09], // C0 controls except line feed (ESC lives here)
  [0x0b, 0x1f],
  [0x7f, 0x9f], // DEL and C1 controls
  [0x200b, 0x200f], // zero-width characters and directional marks
  [0x2028, 0x202e], // line/paragraph separators and bidi embeddings/overrides
  [0x2060, 0x206f], // word joiner, invisible operators, bidi isolates
  [0xfeff, 0xfeff], // byte order mark / zero-width no-break space
];

function isUnsafe(code: number): boolean {
  return UNSAFE_RANGES.some(([from, to]) => code >= from && code <= to);
}

/**
 * Removes everything a terminal or a reader could misinterpret: C0/C1 control
 * characters (ESC, so no escape sequences or bracketed-paste terminators), bidi
 * overrides and zero-width characters. Newlines are kept; tabs become spaces.
 */
export function sanitizeText(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  let result = '';
  for (let i = 0; i < normalized.length; i += 1) {
    if (!isUnsafe(normalized.charCodeAt(i))) {
      result += normalized[i];
    }
  }
  return result;
}

/** Sanitized, whitespace-collapsed single line, cut to `max` characters. */
export function oneLine(text: string, max: number): string {
  const flat = sanitizeText(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

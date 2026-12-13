/**
 * Colours of tags (#1116): the colour a tag has (Paperless-ngx gives every tag one, the built-in
 * archive when it is set under Tags & metadata), or else one of a palette picked by its name, so a
 * tag always looks the same. The text on it is black or white, whichever reads better.
 */

/** Distinct, saturated colours that hold white or black text. */
const PALETTE = [
  '#e11d48',
  '#db2777',
  '#c026d3',
  '#7c3aed',
  '#4f46e5',
  '#2563eb',
  '#0284c7',
  '#0891b2',
  '#0d9488',
  '#059669',
  '#16a34a',
  '#65a30d',
  '#ca8a04',
  '#d97706',
  '#ea580c',
  '#dc2626',
  '#a16207',
  '#475569',
];

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The colour of a tag: its own (a #rgb or #rrggbb value) or one picked from the palette by its name. */
export function tagColor(name: string, color?: string | null): string {
  if (color && HEX.test(color.trim())) return color.trim();
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (Math.imul(hash, 31) + ch.codePointAt(0)!) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

/** Relative luminance (WCAG) of a #rgb or #rrggbb colour. */
function luminance(hex: string): number {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black or white text on `background`, whichever has the higher contrast. */
export function textOn(background: string): '#000000' | '#ffffff' {
  const l = luminance(background);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

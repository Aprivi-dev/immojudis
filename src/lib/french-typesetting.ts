/** Apostrophes courbes, et espaces insécables devant une ponctuation, une unité ou un groupe de chiffres. */
export function typeset(text: string): string {
  return text
    .replaceAll("'", "’")
    .replace(/ (?=[;:!?»%€]|m²)|(?<=«) |(?<=\d) (?=\d{3}(?!\d))/g, "\u00a0");
}

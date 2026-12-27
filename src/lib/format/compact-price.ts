/**
 * Un prix abrégé : « 150 k€ », « 1,5 M€ ». Hors de `format/numbers` exprès : les pages publiques chargent ce
 * module-là, et ne montrent aucun prix abrégé.
 */
export function compactPrice(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "Prix";
  if (Math.abs(value) >= 1_000_000) {
    return `${new Intl.NumberFormat("fr-FR", {
      maximumFractionDigits: Math.abs(value) >= 10_000_000 ? 0 : 1,
    }).format(value / 1_000_000)} M€`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${Math.round(value / 1_000).toLocaleString("fr-FR")} k€`;
  }
  return `${value.toLocaleString("fr-FR")} €`;
}

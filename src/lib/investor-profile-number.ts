import { readNumericInput } from "@/lib/parse-numeric-input";

export type ProfileNumberResult =
  | { ok: true; value: number | null }
  | { ok: false; message: string };

const PERCENT = /^\d+(?:[.,]\d{1,2})?%?$/;

/**
 * Lit un montant entier ou un pourcentage (`decimals`) du formulaire du profil, comme les autres nombres
 * du site (`readNumericInput`). Un champ vide est une valeur absente (`null`), pas une erreur : chaque
 * hypothèse est facultative. Un pourcentage n'a que « % » pour unité et au plus deux décimales : « 3.500 »
 * est refusé, car il peut valoir 3,5 ou 3 500.
 */
export function parseProfileNumber(
  raw: string,
  { max, label, decimals }: { max: number; label: string; decimals: boolean },
): ProfileNumberResult {
  const value = readNumericInput(raw, decimals ? "rate" : "amount");
  if (value === null) return { ok: true, value };
  const refused =
    value === undefined ||
    value < 0 ||
    (decimals ? !PERCENT.test(raw.replace(/\s/g, "")) : !Number.isInteger(value));
  if (refused) {
    return {
      ok: false,
      message: `${label} : saisissez un nombre${decimals ? "" : " entier"}, en chiffres seulement.`,
    };
  }
  if (value > max) {
    return {
      ok: false,
      message: `${label} : le maximum est ${new Intl.NumberFormat("fr-FR").format(max)}.`,
    };
  }
  return { ok: true, value };
}

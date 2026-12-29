export function normalizePostalCode(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/** Le 16e arrondissement de Paris a deux codes postaux, 75016 et 75116 : chercher l'un, c'est chercher les deux. */
export function equivalentPostalCodes(postalCode: string): string[] {
  const code = normalizePostalCode(postalCode);
  return code === "75016" || code === "75116" ? ["75016", "75116"] : [code];
}

/** Les écritures en base d'un code postal cherché : les annonces donnent « 33000 » ou « 33 000 ». */
export function storedPostalCodes(postalCode: string): string[] {
  return equivalentPostalCodes(postalCode).flatMap((code) => [
    code,
    `${code.slice(0, 2)} ${code.slice(2)}`,
  ]);
}

export function samePostalCode(value: string | null | undefined, wanted: string): boolean {
  return equivalentPostalCodes(wanted).includes(normalizePostalCode(value));
}

const WRITTEN_POSTAL_CODE = String.raw`\b\d{2} ?\d{3}\b`;

/** Les codes postaux écrits dans un libellé (« 69003 Lyon », « Paris (75 011, 75 012) »), sans leur espace. */
export function writtenPostalCodes(label: string): string[] {
  return (label.match(new RegExp(WRITTEN_POSTAL_CODE, "g")) ?? []).map(normalizePostalCode);
}

/** « 75000 Paris » et « Paris (75012) » sans leur code postal. */
export function withoutPostalCodes(label: string): string {
  return label.replace(new RegExp(`\\(?${WRITTEN_POSTAL_CODE}\\)?`, "g"), " ");
}

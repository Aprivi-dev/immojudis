export function normalizePostalCode(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/** Le 16e arrondissement de Paris a deux codes postaux, 75016 et 75116 : chercher l'un, c'est chercher les deux. */
export function equivalentPostalCodes(postalCode: string): string[] {
  const code = normalizePostalCode(postalCode);
  return code === "75016" || code === "75116" ? ["75016", "75116"] : [code];
}

export function samePostalCode(value: string | null | undefined, wanted: string): boolean {
  return equivalentPostalCodes(wanted).includes(normalizePostalCode(value));
}

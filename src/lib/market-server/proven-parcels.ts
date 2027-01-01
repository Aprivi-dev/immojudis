import type { LandParcelReference } from "@/lib/land-report-types";

/** Une référence cadastrale de la vente (`soldParcelReferences`), jamais la parcelle sous un point. */
export type ProvenParcelReference = Pick<LandParcelReference, "section" | "number"> &
  Partial<Pick<LandParcelReference, "codeInsee" | "prefix">>;

/**
 * Les identifiants cadastraux des parcelles vendues, écrits comme dans DVF : commune (5), préfixe (3),
 * section (2), numéro (4). `communeCode` : la commune du bien, pour une référence qui ne dit pas la
 * sienne ; `null` si elle n'est pas sûre. Une référence incomplète ne donne aucun identifiant.
 */
export function provenParcelIds(
  references: ProvenParcelReference[],
  {
    communeCode,
    officialCommuneCode,
  }: {
    communeCode: string | null;
    /** Le code de l'arrondissement pour Paris, Lyon et Marseille : c'est lui que porte l'identifiant. */
    officialCommuneCode: (code: string) => string;
  },
): string[] {
  const ids = references.flatMap(({ codeInsee, prefix, section, number }) => {
    const commune = codeInsee ?? communeCode;
    if (!commune || !section || !number) return [];
    const id = [
      officialCommuneCode(commune),
      prefix || "000",
      section.toUpperCase().padStart(2, "0"),
      number.padStart(4, "0"),
    ].join("");
    return /^(?:\d{2}|2[AB])\d{3}\d{3}[0-9A-Z]{2}\d{4}$/.test(id) ? [id] : [];
  });
  return [...new Set(ids)].sort();
}

/** `parcelId` d'une transaction ; « A+B » : vendue sur plusieurs parcelles, toutes doivent être prouvées. */
export function isProvenParcel(parcelId: string, provenIds: readonly string[]): boolean {
  return parcelId.split("+").every((id) => provenIds.includes(id));
}

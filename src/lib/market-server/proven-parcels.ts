import type { LandParcelReference } from "@/lib/land-report-types";
import type { MarketAddressSale } from "@/lib/market-server/types";

/** Une référence cadastrale de la vente (`soldParcelReferences`), jamais la parcelle sous un point. */
export type ProvenParcelReference = Pick<LandParcelReference, "section" | "number"> &
  Partial<Pick<LandParcelReference, "codeInsee" | "prefix">>;

/**
 * Une parcelle vendue, écrite comme dans un identifiant cadastral : commune (5), préfixe (3), section et
 * numéro (6). `prefix` vaut `null` quand il n'est pas connu : la même section et le même numéro peuvent
 * exister dans plusieurs quartiers ou anciennes communes.
 */
export type SoldParcel = { commune: string; prefix: string | null; sectionNumber: string };

/** Une vente DVF qui porte la commune, la section et le numéro d'une parcelle vendue. */
export type ParcelSale = MarketAddressSale & { parcelId: string };

/** Codes de Paris, Lyon et Marseille entiers : un identifiant porte celui de l'arrondissement. */
const CITY_WITH_ARRONDISSEMENTS = /^(?:75056|69123|13055)$/;
/** Plus de références à vérifier au cadastre que cela : les suivantes restent non prouvées. */
const MAX_CHECKED_PARCELS = 4;

/**
 * Les parcelles vendues. `communeCode` : la commune du bien, pour une référence qui ne dit pas la sienne ;
 * `null` si elle n'est pas sûre. Une référence incomplète n'en donne aucune.
 */
export function soldParcels(
  references: ProvenParcelReference[],
  {
    communeCode,
    officialCommuneCode,
  }: {
    communeCode: string | null;
    /** Le code de l'arrondissement pour Paris, Lyon et Marseille, quand il est connu. */
    officialCommuneCode: (code: string) => string;
  },
): SoldParcel[] {
  return references.flatMap(({ codeInsee, prefix, section, number }) => {
    const code = codeInsee ?? communeCode;
    if (!code || !section || !number) return [];
    const commune = officialCommuneCode(code);
    const sectionNumber = `${section.toUpperCase().padStart(2, "0")}${number.padStart(4, "0")}`;
    const complete =
      /^(?:\d{2}|2[AB])\d{3}$/.test(commune) &&
      !CITY_WITH_ARRONDISSEMENTS.test(commune) &&
      /^[0-9A-Z]{2}\d{4}$/.test(sectionNumber) &&
      (!prefix || /^\d{3}$/.test(prefix));
    return complete ? [{ commune, prefix: prefix || null, sectionNumber }] : [];
  });
}

/** `parcelId` d'une transaction ; « A+B » : vendue sur plusieurs parcelles. */
const idsOf = (parcelId: string) => parcelId.split("+");

function matches(id: string, { commune, prefix, sectionNumber }: SoldParcel): boolean {
  return (
    id.length === 14 &&
    id.startsWith(commune) &&
    id.endsWith(sectionNumber) &&
    (prefix == null || id.slice(5, 8) === prefix)
  );
}

/** La transaction peut être celle du bien : toutes ses parcelles sont citées par la vente. */
export function mayBeSoldParcel(parcelId: string, sold: readonly SoldParcel[]): boolean {
  return idsOf(parcelId).every((id) => sold.some((parcel) => matches(id, parcel)));
}

/**
 * Les ventes passées des parcelles prouvées. Une référence sans préfixe ne prouve la sienne que si elle
 * est unique dans la commune (`isOnlyParcel`), ce qui n'est demandé que si une vente la porte.
 * `proven` : l'absence de vente peut être affirmée, ou les ventes rendues sont bien celles du bien.
 */
export async function provenHistory(
  sales: readonly ParcelSale[],
  sold: readonly SoldParcel[],
  isOnlyParcel: (parcelId: string) => Promise<boolean>,
): Promise<{ proven: boolean; sales: MarketAddressSale[] }> {
  const saleIds = [...new Set(sales.flatMap((sale) => idsOf(sale.parcelId)))];
  const isProvenByReference = (id: string) =>
    sold.some((parcel) => parcel.prefix != null && matches(id, parcel));
  const toCheck = saleIds.filter((id) => !isProvenByReference(id)).slice(0, MAX_CHECKED_PARCELS);
  const checks = await Promise.all(toCheck.map((id) => isOnlyParcel(id)));
  const proven = new Set([
    ...saleIds.filter(isProvenByReference),
    ...toCheck.filter((_, index) => checks[index]),
  ]);

  const history = sales
    .filter((sale) => idsOf(sale.parcelId).every((id) => proven.has(id)))
    .map(({ parcelId: _parcelId, ...sale }) => sale);
  const everyParcelProven =
    sold.length > 0 &&
    sold.every((parcel) => parcel.prefix != null || [...proven].some((id) => matches(id, parcel)));
  return { proven: history.length > 0 || everyParcelProven, sales: history };
}

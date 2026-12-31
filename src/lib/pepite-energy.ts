// DPE retenu pour le coût de rénovation énergétique de la règle pepite-v1.2 et suivantes. Fonctions PURES : les
// lectures (`auction_sale_dpe_matches`, `raw_payload`) sont faites par l'appelant (`pepite-context.server.ts`).
//
// Depuis pepite-v1.3 et v2.2 (`saleDpeFirst`), l'ordre est celui de la fiche (`extractDpe`, `dpe.ts`) : la classe de
// l'annonce (`raw_payload.source_energy_diagnostics.dpe_class`), sinon celle des pièces (`piecesDpeClass`), sinon, pour
// une maison seulement, celle du diagnostic de l'ADEME rapproché avec une confiance d'au moins
// `PEPITE_DPE_MIN_CONFIDENCE`. Le rapprochement d'un appartement peut désigner le voisin de palier : jamais lu ici.
// pepite-v1.2 et v2.1 gardent leur ordre : l'ADEME de cette confiance, sinon l'annonce.
// Pas de DPE : classe nulle, aucun coût ajouté, et la règle le signale dans les détails.
import {
  extractDpe,
  normalizeDpeClass,
  type DpeClass,
  type StructuredDpeDiagnostic,
} from "@/lib/dpe";
import { PEPITE_DPE_MIN_CONFIDENCE, type PepiteEnergyInput } from "@/lib/pepite-policy";

/** Ce que la règle lit d'une ligne de `auction_sale_dpe_matches`. */
export type PepiteDpeRow = {
  diagnostic_number: string | null;
  dpe_class: string | null;
  established_at: string | null;
  confidence: number | null;
  property_type: string | null;
};

/** Une ligne lue, au format des diagnostics structurés de la fiche (les champs que la règle ne lit pas restent nuls). */
export function pepiteDpeDiagnostic(row: PepiteDpeRow): StructuredDpeDiagnostic {
  return {
    diagnosticNumber: row.diagnostic_number,
    dpeClass: normalizeDpeClass(row.dpe_class),
    gesClass: null,
    establishedAt: row.established_at,
    validUntil: null,
    propertyType: row.property_type,
    surfaceM2: null,
    energyConsumptionKwhM2Year: null,
    emissionsKgCo2M2Year: null,
    confidence: typeof row.confidence === "number" ? row.confidence : null,
    sourceApi: null,
  };
}

/** Le DPE retenu, dans l'ordre de la version de la règle (voir en tête). */
export function selectPepiteDpe({
  diagnostics,
  listingClass,
  piecesClass,
  saleDpeFirst,
}: {
  diagnostics: readonly StructuredDpeDiagnostic[];
  listingClass: unknown;
  /** `piecesDpeClass` ; ignorée par les versions qui ne la lisaient pas. */
  piecesClass: DpeClass | null;
  saleDpeFirst: boolean;
}): PepiteEnergyInput {
  const confident = diagnostics.filter(
    (diagnostic) => (diagnostic.confidence ?? 0) >= PEPITE_DPE_MIN_CONFIDENCE,
  );
  const listing = { source_blocks: { dpe_class: listingClass }, documents_rich: null };
  const ademeOnly = { source_blocks: null, documents_rich: null };
  let dpe;
  if (saleDpeFirst) {
    const houses = confident.filter((diagnostic) => diagnostic.propertyType === "maison");
    dpe = extractDpe(listing, houses, piecesClass);
  } else {
    dpe = extractDpe(ademeOnly, confident);
    if (!dpe.class) dpe = extractDpe(listing);
  }
  if (!dpe.class || !dpe.source) return { dpeClass: null, dpeSource: null };
  return {
    dpeClass: dpe.class,
    dpeSource: dpe.source === "source_blocks" ? "listing" : dpe.source,
  };
}

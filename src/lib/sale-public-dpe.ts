import { getSupabase } from "@/integrations/supabase/lazy";
import {
  ademeGapNotice,
  dpeClassFromText,
  extractDpe,
  normalizeDpeClass,
  piecesDpeClass,
  type DpeClass,
} from "@/lib/dpe";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import type { DocumentReadingResponse } from "@/lib/document-reading";
import { formatDate } from "@/lib/format/dates";
import { formatSurface } from "@/lib/format/numbers";
import { assertCloudConfigured } from "@/lib/query-configuration";
import type { AuctionSale } from "@/lib/types";

/** DPE de la base publique de l'ADEME rapproché d'une vente. */
export type PublicDpeMatch = {
  dpeClass: DpeClass;
  establishedAt: string;
  surfaceM2: number | null;
  /** Numéro de voie du diagnostic, quand la vente en a plusieurs (« 12-14 »). */
  addressNumber: string | null;
  /** Jour de la dernière mise à jour du jeu, annoncé par l'ADEME au moment de la recherche. */
  datasetUpdatedOn: string;
};

/** Ce que la base sait du DPE d'une vente en dehors de l'annonce (`get_sale_dpe`). */
export type SaleDpeFacts = {
  /** Classe extraite d'une pièce par le pipeline : une des deux entrées de `piecesDpeClass`. */
  extractedClass: DpeClass | null;
  match: PublicDpeMatch | null;
};

/** Ces faits, pour un compte qui reçoit les données complètes de la vente (la base en est juge). */
export async function fetchSaleDpe(saleId: string): Promise<SaleDpeFacts | null> {
  if (!assertCloudConfigured()) return null;
  const { data, error } = await (await getSupabase()).rpc("get_sale_dpe", { p_sale_id: saleId });
  if (error) throw error;
  const row = data?.[0];
  if (!row) return null;
  const dpeClass = normalizeDpeClass(row.dpe_class);
  return {
    extractedClass: normalizeDpeClass(row.pieces_dpe_class),
    match:
      dpeClass && row.established_at && row.dataset_updated_on
        ? {
            dpeClass,
            establishedAt: row.established_at,
            surfaceM2: row.surface_m2,
            addressNumber: row.address_number,
            datasetUpdatedOn: row.dataset_updated_on,
          }
        : null,
  };
}

export type SaleDpeDisplay = {
  /** Classe donnée par la vente (annonce, pièces ou dossier) ; jamais celle de l'ADEME : la note sur la location s'y fie. */
  saleClass: DpeClass | null;
  label: string | null;
  /** L'écart entre la classe de la vente, qui reste affichée, et celle de l'ADEME. */
  gap: string | null;
  /** Renseigné quand `label` vient de l'ADEME : la vente ne donne aucune classe. */
  publicData: { origin: string; caution: string; surface: string | null } | null;
};

/**
 * Ce que la fiche dit du DPE : l'annonce, sinon les pièces, sinon les textes du dossier, sinon l'ADEME. La classe de
 * l'ADEME ne sert ici qu'à cette ligne : le plafond, l'estimation et la note sur la location ne la lisent pas. Ailleurs,
 * elle sert aussi au rapport, à l'explorateur DPE et, pour une maison, à la règle des pépites.
 *
 * `reading` : la lecture des pièces, `null` tant qu'elle n'est pas connue. L'ADEME attend cette réponse : une classe lue
 * dans une pièce passerait devant.
 */
export function saleDpeDisplay(
  sale: AuctionSale,
  facts: SaleDpeFacts | null,
  reading: Extract<DocumentReadingResponse, { access: "full" }> | null,
): SaleDpeDisplay {
  const match = facts?.match ?? null;
  const received = sale.accepted_reply_facts?.energy;
  const listing = extractDpe(sale).class;
  const pieces = piecesDpeClass({
    extractedClass: facts?.extractedClass,
    readingPoints: reading?.points ?? null,
  });
  const file = buildDpeAnalysis(sale).class;
  const saleClass = listing ?? pieces ?? file;
  const stated = saleClass ?? (received ? dpeClassFromText(received) : null);
  if (stated) {
    const source = listing ? "source_blocks" : pieces ? "documents" : "text";
    return {
      saleClass,
      // Un DPE reçu par e-mail est affiché tel quel par la fiche.
      label: saleClass && `DPE ${saleClass}${source === "documents" ? ", lu dans les pièces" : ""}`,
      gap: ademeGapNotice(source, stated, match?.dpeClass),
      publicData: null,
    };
  }
  // Une réponse reçue sans classe lisible (« DPE vierge ») : rien à lui ajouter.
  if (received || !match || !reading)
    return { saleClass: null, label: null, gap: null, publicData: null };
  const number = match.addressNumber ? ` (n° ${match.addressNumber})` : "";
  const confirmation =
    reading.status === "completed"
      ? "non confirmée par l’annonce ni par les pièces"
      : "non confirmée par l’annonce ; aucune pièce de la vente n’a été lue";
  return {
    saleClass: null,
    label: `DPE ${match.dpeClass}`,
    gap: null,
    publicData: {
      origin: `Diagnostic du ${formatDate(match.establishedAt)} rapproché par l’adresse${number}.`,
      caution: `Donnée publique, ${confirmation}. Elle peut concerner un autre logement à cette adresse. Source : ADEME, DPE Logements existants (depuis juillet 2021), données mises à jour le ${formatDate(match.datasetUpdatedOn)}, Licence Ouverte 2.0.`,
      surface: match.surfaceM2 ? formatSurface(match.surfaceM2) : null,
    },
  };
}

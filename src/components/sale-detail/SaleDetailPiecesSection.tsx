"use client";

import { LaunchOfferIncludedTag } from "@/components/LaunchOfferIncludedTag";
import { DetailSection, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { DocumentReadingSection } from "@/components/sale-detail/DocumentReadingSection";
import { DossierQuestionSection } from "@/components/sale-detail/DossierQuestionSection";
import { ListingGapsSection } from "@/components/sale-detail/ListingGapsSection";
import { SaleDocumentsSection } from "@/components/sale-detail/SaleDetailSections";
import type { SaleAccessMode } from "@/lib/query-keys";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { cahierConsultationLine } from "@/lib/sale-procedure-labels";
import type { AuctionSale } from "@/lib/types";
import layoutStyles from "./SaleDetailLayout.module.css";

/**
 * Section 03 de la fiche, « Pièces du dossier » : où consulter le cahier (cible du lien « Où consulter le cahier »
 * des mentions de l'avocat poursuivant, même ligne que la fiche publique), les pièces transmises par l'avocat
 * poursuivant (mentionnées sans fichier, `sale.lawyer_pieces`), la liste des pièces, leur lecture, les écarts
 * avec l'annonce et les questions libres au dossier.
 */
export function SaleDetailPiecesSection({
  saleId,
  sale,
  documentsOpen,
  onDocumentsOpenChange,
  locked,
  force,
  readingEnabled,
  access,
  userKey,
}: {
  saleId: string;
  sale: AuctionSale;
  documentsOpen: boolean;
  onDocumentsOpenChange: (open: boolean) => void;
  locked: boolean;
  /** Une ancre a demandé la section : ses blocs lourds montent sans attendre le défilement. */
  force: boolean;
  readingEnabled: boolean;
  access: SaleAccessMode;
  userKey: string | undefined;
}) {
  const cahier = cahierConsultationLine(getSaleProcedure(sale));
  return (
    <DetailSection id="pieces">
      {cahier ? (
        <p className="max-w-[78ch] leading-relaxed text-ink-soft">
          <b className="font-semibold text-brand-navy">Cahier des conditions de vente</b> : {cahier}
        </p>
      ) : null}
      {/* Pièces transmises par l'avocat poursuivant : mentionnées, jamais servies (compte qui reçoit les pièces). */}
      {sale.lawyer_pieces?.length ? (
        <div data-testid="lawyer-pieces" className="max-w-[78ch] leading-relaxed text-ink-soft">
          <ul className="grid gap-1">
            {sale.lawyer_pieces.map((piece, index) => (
              <li key={`${index}|${piece.mention}`}>{piece.mention}.</li>
            ))}
          </ul>
          <p className="mt-2 text-[15px]">
            {sale.lawyer_pieces.length > 1
              ? "Les fichiers ne sont pas diffusés : ils peuvent nommer les parties à la procédure."
              : "Le fichier n’est pas diffusé : il peut nommer les parties à la procédure."}
          </p>
        </div>
      ) : null}
      <SaleDocumentsSection
        sale={sale}
        open={documentsOpen}
        onOpenChange={onDocumentsOpenChange}
        locked={locked}
      />
      <div className={`grid ${layoutStyles.sectionGroup}`}>
        <LaunchOfferIncludedTag />
        <WhenNear force={force} placeholder="Lecture des pièces du dossier…">
          <DocumentReadingSection
            saleId={saleId}
            enabled={readingEnabled}
            access={access}
            userKey={userKey}
          />
          <ListingGapsSection
            saleId={saleId}
            enabled={readingEnabled}
            access={access}
            userKey={userKey}
          />
          <DossierQuestionSection
            saleId={saleId}
            enabled={readingEnabled}
            access={access}
            userKey={userKey}
          />
        </WhenNear>
      </div>
    </DetailSection>
  );
}

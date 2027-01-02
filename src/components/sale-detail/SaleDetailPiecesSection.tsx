"use client";

import { Fold, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { DocumentReadingSection } from "@/components/sale-detail/DocumentReadingSection";
import { DossierQuestionSection } from "@/components/sale-detail/DossierQuestionSection";
import { ListingGapsSection } from "@/components/sale-detail/ListingGapsSection";
import { SaleDocumentsSection } from "@/components/sale-detail/SaleDetailSections";
import { CLOSED_FOR_SALE_TEXT } from "@/components/sale-detail/UnlockCallToAction";
import type { SaleAccessMode } from "@/lib/query-keys";
import { collectSaleDocuments } from "@/lib/sale-documents";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { cahierConsultationLine } from "@/lib/sale-procedure-labels";
import { salePieceCount } from "@/lib/sale-sheet-contents";
import type { AuctionSale } from "@/lib/types";

/**
 * « Les pièces » du dossier, repliées : où consulter le cahier (cible du lien « Où consulter le cahier » des
 * mentions de l'avocat poursuivant, même ligne que la fiche publique), les pièces transmises par l'avocat
 * poursuivant (mentionnées sans fichier, `sale.lawyer_pieces`), la liste des pièces, leur lecture, les écarts
 * avec l'annonce et les questions libres au dossier.
 */
export function SaleDetailPiecesSection({
  saleId,
  sale,
  locked,
  force,
  readingEnabled,
  access,
  userKey,
}: {
  saleId: string;
  sale: AuctionSale;
  locked: boolean;
  /** Une ancre a demandé la section : ses blocs lourds montent sans attendre le défilement. */
  force: boolean;
  readingEnabled: boolean;
  access: SaleAccessMode;
  userKey: string | undefined;
}) {
  const cahier = cahierConsultationLine(getSaleProcedure(sale));
  const noPieces = salePieceCount(sale, { locked }) === 0;
  const documentCount = collectSaleDocuments(sale).length;
  return (
    <Fold
      id="pieces"
      title="Les pièces"
      summary={
        documentCount > 0
          ? `${documentCount} pièce${documentCount > 1 ? "s" : ""}, leur lecture et les écarts avec l’annonce`
          : locked && (sale.document_count ?? 0) > 0
            ? CLOSED_FOR_SALE_TEXT
            : "Aucune pièce publiée à ce jour"
      }
    >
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
          <p className="mt-2 text-note">
            {sale.lawyer_pieces.length > 1
              ? "Les fichiers ne sont pas diffusés : ils peuvent nommer les parties à la procédure."
              : "Le fichier n’est pas diffusé : il peut nommer les parties à la procédure."}
          </p>
        </div>
      ) : null}
      <SaleDocumentsSection sale={sale} locked={locked} />
      <WhenNear
        force={force}
        placeholder={noPieces ? "Lecture de l’annonce…" : "Lecture des pièces du dossier…"}
      >
        <DocumentReadingSection
          saleId={saleId}
          enabled={readingEnabled}
          access={access}
          userKey={userKey}
          noPieces={noPieces}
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
    </Fold>
  );
}

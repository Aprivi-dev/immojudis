"use client";

import { DocumentsList } from "@/components/DocumentsList";
import { CLOSED_FOR_SALE_TEXT, ClosedForSale } from "@/components/sale-detail/UnlockCallToAction";
import { collectSaleDocuments } from "@/lib/sale-documents";
import { isPersistedSale } from "@/lib/example-sale-identity";
import { listingSaleStatus } from "@/lib/listing-evidence";
import { LawyerReferralButton } from "@/components/LawyerReferralButton";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  lawyerRequirementLabel,
  participationModeLabel,
  saleProcedureIsConfirmed,
} from "@/lib/sale-procedure-labels";
import type { AuctionSale } from "@/lib/types";

export function SaleDocumentsSection({
  sale,
  open,
  onOpenChange,
  locked = false,
}: {
  sale: AuctionSale;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Free account, sale not unlocked: the documents exist but are closed for this sale. */
  locked?: boolean;
}) {
  const documents = collectSaleDocuments(sale);
  // Leur nombre n'est pas dit avant l'ouverture de la vente : seulement qu'il y en a.
  const lockedDocuments = locked && (sale.document_count ?? 0) > 0;
  return (
    <section id="documents" aria-label="Liste des pièces" className="scroll-mt-2">
      <details className="border-b border-rule" open={open}>
        <summary
          className="ruled-link py-6"
          onClick={(event) => {
            event.preventDefault();
            onOpenChange(!open);
          }}
        >
          <span>
            <span className="title-row block">Consulter les pièces du dossier</span>
            {/* Pièces fermées, bloc déplié : la ligne du dessous le dit déjà, avec son lien. */}
            {documents.length === 0 && lockedDocuments && open ? null : (
              <span className="mt-2 block font-normal text-ink-soft">
                {documents.length > 0
                  ? "Consultez les pièces jointes ; vérifiez leur nature et leur date."
                  : lockedDocuments
                    ? CLOSED_FOR_SALE_TEXT
                    : "Aucune pièce attachée à cette annonce pour le moment."}
              </span>
            )}
          </span>
        </summary>
        <div className="pb-6">
          {documents.length > 0 ? (
            <DocumentsList documents={documents} />
          ) : lockedDocuments ? (
            <p className="leading-relaxed text-ink-soft">
              <ClosedForSale />
            </p>
          ) : (
            <p role="status" className="text-ink-soft">
              Les pièces vérifiées apparaîtront ici lorsqu’elles seront disponibles.
            </p>
          )}
        </div>
      </details>
    </section>
  );
}

const LAWYER_ACTION =
  "inline-flex min-h-13 items-center justify-center rounded-full bg-ink-black px-7 font-semibold text-surface transition-colors hover:bg-brand-navy-soft";

export function LawyerSection({ sale }: { sale: AuctionSale }) {
  const procedure = getSaleProcedure(sale);
  const saleStatus = listingSaleStatus(sale);
  const isJudicial = procedure.venueType === "tribunal" && saleProcedureIsConfirmed(procedure);
  const showLawyerDirectory = isJudicial && !saleStatus;
  const organizerName = procedure.organizerName?.trim() || null;
  const hasOrganizerContact = Boolean(procedure.organizerContact?.trim());
  const directoryHref = isPersistedSale(sale)
    ? `/avocats?saleId=${encodeURIComponent(sale.id)}&city=${encodeURIComponent(sale.city ?? "")}`
    : `/avocats?city=${encodeURIComponent(sale.city ?? "")}`;

  return (
    <section id="lawyer" className="@container scroll-mt-2 wrap-break-word">
      {/* Deux colonnes seulement si le bloc est assez large (pas l'écran). */}
      <div className="grid gap-x-16 gap-y-8 border-y border-rule py-10 @3xl:grid-cols-2">
        <div>
          <h3 className="title-row">
            {saleStatus
              ? saleStatus
              : isJudicial
                ? "Prêt à enchérir ? Mandatez l’avocat compétent."
                : "Préparez votre participation avec l’organisateur."}
          </h3>
          <p className="mt-3 max-w-xl leading-relaxed text-ink-soft">
            {saleStatus
              ? "Contactez l’organisateur pour confirmer le résultat ou les suites de la vente avant de préparer une participation."
              : isJudicial
                ? "La représentation par avocat est obligatoire : il vérifie le dossier, reçoit votre mandat et porte les enchères."
                : `${lawyerRequirementLabel(procedure)}. Participation ${participationModeLabel(procedure.participationMode).toLowerCase()} selon les conditions de la vente.`}
          </p>
        </div>
        <div>
          <p className="title-row">
            {showLawyerDirectory
              ? (procedure.eligibleBar ?? sale.tribunal_city ?? "Barreau compétent")
              : (organizerName ?? "Organisateur à confirmer")}
          </p>
          <p className="mt-1 text-ink-soft">
            {showLawyerDirectory
              ? "Annuaire des avocats du barreau"
              : hasOrganizerContact
                ? "Coordonnées mentionnées dans le dossier"
                : "Coordonnées non renseignées"}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-8 gap-y-3">
            {showLawyerDirectory ? (
              <a href={directoryHref} className={LAWYER_ACTION}>
                Voir les avocats disponibles
              </a>
            ) : hasOrganizerContact ? (
              <a href="#rendez-vous" className={LAWYER_ACTION}>
                Consulter les coordonnées du dossier
              </a>
            ) : (
              <p className="text-ink-soft">Coordonnées à confirmer par Immojudis.</p>
            )}
            {isPersistedSale(sale) && isJudicial && !saleStatus ? (
              <LawyerReferralButton saleId={sale.id} className="min-h-11" />
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

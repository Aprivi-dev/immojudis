"use client";

import { DocumentsList } from "@/components/DocumentsList";
import { buttonClasses } from "@/components/ui/primitives";
import { ClosedForSale } from "@/components/sale-detail/UnlockCallToAction";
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

/** Les pièces de la vente : la liste, ou pourquoi elle est vide pour ce compte. */
export function SaleDocumentsSection({
  sale,
  locked = false,
}: {
  sale: AuctionSale;
  /** Free account, sale not unlocked: the documents exist but are closed for this sale. */
  locked?: boolean;
}) {
  const documents = collectSaleDocuments(sale);
  return (
    <section id="documents" aria-label="Liste des pièces">
      {documents.length > 0 ? (
        <DocumentsList documents={documents} />
      ) : (
        <p className="leading-relaxed text-ink-soft">
          {/* Leur nombre n'est pas dit avant l'ouverture de la vente : seulement qu'il y en a. */}
          {locked && (sale.document_count ?? 0) > 0 ? (
            <ClosedForSale />
          ) : (
            "Aucune pièce attachée à cette annonce pour le moment."
          )}
        </p>
      )}
    </section>
  );
}

const LAWYER_ACTION = buttonClasses();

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
      <div className="grid gap-x-16 gap-y-8 @3xl:grid-cols-2">
        <div>
          <h3 className="title-row">
            {saleStatus
              ? saleStatus
              : isJudicial
                ? "Choisir un avocat"
                : "Contacter l’organisateur"}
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
            ) : null}
            {isPersistedSale(sale) && isJudicial && !saleStatus ? (
              <LawyerReferralButton saleId={sale.id} className="min-h-11" />
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

import ArrowUpRight from "lucide-react/dist/esm/icons/arrow-up-right.js";
import { formatDateTime, formatPrice } from "@/lib/format";
import {
  guaranteeCheck,
  guaranteeLabel,
  saleGuarantee,
  type SaleGuarantee,
} from "@/lib/auction-cost-analysis";
import { readableDocumentLabel } from "@/lib/document-file-name";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { SALE_CONDITIONS_BOOK } from "@/lib/guarantee-check";
import { getSaleProcedure, type SaleProcedurePresentation } from "@/lib/sale-procedure";
import {
  guaranteeFactLabel,
  lawyerRequirementLabel,
  overbidLabel,
  participationModeLabel,
  paymentDeadlineLabel,
  saleLegalFrameworkLabel,
  saleProcedureIsConfirmed,
  saleVerificationExplanation,
  saleVerificationLabel,
  saleVenueLabel,
  stateSaleMethodLabel,
} from "@/lib/sale-procedure-labels";
import type { AuctionSale, SaleVerificationStatus } from "@/lib/types";
import type { ReactNode } from "react";
import { Terme } from "@/components/ceiling/Terme";

const VERIFICATION_TONES: Record<SaleVerificationStatus, string> = {
  cross_checked: "text-success",
  verified: "text-success",
  conflict: "text-danger",
  pending: "text-warning",
};

export function SaleProcedurePanel({ sale }: { sale: AuctionSale }) {
  const procedure = getSaleProcedure(sale);
  const guarantee = saleGuarantee(sale);
  const steps = participationSteps(procedure, guarantee);

  return (
    <section
      id="participation"
      className="@container grid scroll-mt-2 gap-14 wrap-break-word pb-10 pt-4"
      aria-labelledby="sale-procedure-title"
    >
      <div className="grid gap-x-16 gap-y-6 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="min-w-0">
          <h3 id="sale-procedure-title" className="title-row">
            {saleVenueLabel(procedure.venueType)}
          </h3>
          <p className="mt-1 text-ink-soft">Organisation de la vente</p>
          <p className="mt-4 max-w-[70ch] leading-relaxed">
            {procedure.venueType === "state"
              ? `Mode de cession : ${stateSaleMethodLabel(procedure)}. Vérifiez les conditions publiées par le service vendeur avant toute démarche.`
              : `${lawyerRequirementLabel(procedure)}. Immojudis réunit ici les démarches, délais et justificatifs utiles pour participer.`}
          </p>
        </div>
        <div>
          <p
            className={`flex items-baseline gap-2.5 font-semibold ${VERIFICATION_TONES[procedure.verificationStatus]}`}
          >
            <i aria-hidden className="size-2 shrink-0 bg-current" />
            {saleVerificationLabel(procedure.verificationStatus)}
          </p>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
            {saleVerificationExplanation(procedure.verificationStatus)}
          </p>
        </div>
      </div>

      <div>
        <h4 className="title-row">Ce que cela change pour vous</h4>
        <dl className="mt-6 grid gap-x-12 border-b border-rule @md:grid-cols-2">
          {procedure.venueType === "state" ? (
            <ProcedureFact
              label="Mode de cession"
              value={stateSaleMethodLabel(procedure)}
              detail="La procédure exacte et les critères de recevabilité figurent dans l'annonce officielle."
            />
          ) : (
            <ProcedureFact
              label="Représentation"
              value={lawyerRequirementLabel(procedure)}
              detail={procedure.eligibleBar ?? procedure.lawyerNote}
            />
          )}
          <ProcedureFact
            label={guaranteeFactLabel(procedure.venueType)}
            value={guaranteeLabel(procedure, guarantee)}
            detail={guaranteeDetail(procedure, guarantee)}
          />
          <ProcedureFact
            label={procedure.venueType === "state" ? "Règlement" : "Paiement du prix"}
            value={
              procedure.venueType === "tribunal"
                ? paymentDeadlineLabel(procedure.paymentDeadlineDays)
                : procedure.paymentDeadlineDays != null
                  ? `${procedure.paymentDeadlineDays} jours selon les conditions de vente`
                  : "À confirmer dans les conditions de vente"
            }
            detail={
              procedure.financingCondition === false
                ? "Financement à sécuriser avant la vente : pas de condition suspensive usuelle."
                : "Conditions de financement à confirmer dans le dossier."
            }
          />
          {procedure.venueType !== "state" ? (
            <ProcedureFact
              label={<Terme terme="surenchere">Surenchère</Terme>}
              value={overbidLabel(procedure)}
              detail={procedure.overbidNote}
            />
          ) : (
            <ProcedureFact
              label="Dossier officiel"
              value="Conditions à consulter"
              detail="Vérifiez le calendrier, les pièces à remettre et les frais propres à cette cession."
            />
          )}
          <ProcedureFact
            label={procedure.venueType === "state" ? "Service vendeur" : "Lieu / organisme"}
            value={
              procedure.venueType === "state"
                ? (procedure.organizerName ?? procedure.venueName ?? "À confirmer")
                : (procedure.venueName ?? "À confirmer")
            }
            detail={procedure.venueAddress}
          />
          <ProcedureFact
            label="Mode de participation"
            value={participationModeLabel(procedure.participationMode)}
          />
          <ProcedureFact
            label="Cadre juridique"
            value={saleLegalFrameworkLabel(procedure.legalFramework)}
          />
          {procedure.venueType !== "state" ? (
            <ProcedureFact
              label="Rétractation"
              value={
                procedure.coolingOffPeriod === false ? "Aucun délai de rétractation" : "À confirmer"
              }
            />
          ) : null}
        </dl>
      </div>

      <div>
        <h4 className="title-row">Votre parcours de participation</h4>
        <ol className="mt-6 grid gap-x-12 border-b border-rule @md:grid-cols-2">
          {steps.map((step, index) => (
            <li
              key={step.title}
              className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-baseline gap-3 border-t border-rule py-4"
            >
              <span className="figure text-[1.75rem] text-gold-text">{index + 1}</span>
              <div>
                <p className="text-lg font-semibold">{step.title}</p>
                <p className="mt-1 leading-relaxed text-ink-soft">{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>

        {procedure.organizerName || procedure.organizerContact ? (
          <div className="mt-8">
            <p className="text-ink-soft">Contact de la vente</p>
            <p className="mt-1 text-lg font-semibold">
              {procedure.organizerName ?? "Coordonnées disponibles"}
            </p>
            {procedure.organizerContact ? (
              <p className="break-words text-ink-soft">{procedure.organizerContact}</p>
            ) : null}
          </div>
        ) : null}
      </div>

      <VerificationDetails procedure={procedure} />
    </section>
  );
}

function ProcedureFact({
  label,
  value,
  detail,
}: {
  label: ReactNode;
  value: string;
  detail?: string | null;
}) {
  return (
    <div className="border-t border-rule py-4">
      <dt className="text-[15px] text-ink-soft">{label}</dt>
      <dd className="mt-1 text-lg font-semibold leading-snug">{value}</dd>
      {detail ? <dd className="mt-1 text-[15px] leading-relaxed text-ink-soft">{detail}</dd> : null}
    </div>
  );
}

function VerificationDetails({ procedure }: { procedure: SaleProcedurePresentation }) {
  // A case document of a sale that was not unlocked comes without its url (the documents are opened by
  // an unlock or the Analyse offer): it is listed by its label, without a link.
  const listedSources = procedure.sources.flatMap((source, index) => {
    const href = safeExternalHttpUrl(source.url);
    const shown = (name: string | null | undefined) =>
      name && source.kind === "document"
        ? readableDocumentLabel(name, source.url, source.document_type)
        : name;
    return href || source.kind === "document"
      ? [
          {
            key: href ?? `document-${index}`,
            href,
            label: shown(source.label) ?? shown(source.source_name) ?? `Source ${index + 1}`,
            sourceName: shown(source.source_name),
          },
        ]
      : [];
  });

  return (
    <details className="border-b border-rule">
      <summary className="ruled-link">
        <span>
          Vérification Immojudis
          {listedSources.length
            ? ` · ${listedSources.length} source${listedSources.length > 1 ? "s" : ""}`
            : null}
          <span className="block text-sm font-normal text-ink-soft">
            {procedure.verifiedAt
              ? `contrôlé ${formatDateTime(procedure.verifiedAt)}`
              : "date à confirmer"}
          </span>
        </span>
      </summary>
      <div className="grid gap-x-12 gap-y-6 pb-7 @2xl:grid-cols-2">
        {/* Without the Analyse offer the listing source is not served: without any other source,
            the column is left out rather than shown empty. */}
        {listedSources.length ? (
          <div>
            <p className="text-ink-soft">Sources contrôlées</p>
            <ul className="mt-2 space-y-2">
              {listedSources.map((source) => (
                <li key={source.key}>
                  {source.href ? (
                    <a
                      href={source.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-action"
                    >
                      {source.label}
                      <ArrowUpRight className="size-4 shrink-0" aria-hidden />
                    </a>
                  ) : (
                    <span className="font-semibold">{source.label}</span>
                  )}
                  {source.sourceName && source.sourceName !== source.label ? (
                    <p className="text-[15px] text-ink-soft">{source.sourceName}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div>
          <p className="text-ink-soft">Points encore ouverts</p>
          {procedure.issues.length ? (
            <ul className="mt-2 space-y-2 leading-relaxed">
              {procedure.issues.map((issue) => (
                <li key={issue} className="flex items-baseline gap-2.5">
                  <i aria-hidden className="size-2 shrink-0 bg-warning" />
                  {issue}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 font-semibold">Aucun conflit détecté sur le mode de vente publié.</p>
          )}
        </div>
      </div>
    </details>
  );
}

/**
 * Le détail du fait de la garantie : d'où vient le montant, à confirmer dans le cahier (tribunal) ou
 * les conditions de vente, modalités à confirmer tant qu'une vente au tribunal n'est pas confirmée ;
 * la note de la procédure quand le montant est lu pour la vente ou absent.
 */
function guaranteeDetail(
  procedure: SaleProcedurePresentation,
  guarantee: SaleGuarantee | null,
): string {
  const tribunal = procedure.venueType === "tribunal";
  const conditions = tribunal ? SALE_CONDITIONS_BOOK : "les conditions de vente";
  if (guarantee?.origin === "published") {
    return `Montant indiqué dans l’annonce : ${
      tribunal && !saleProcedureIsConfirmed(procedure)
        ? "modalités à confirmer"
        : `${guaranteeCheck(guarantee)} dans ${conditions}`
    }.`;
  }
  if (guarantee?.origin !== "calculated") return procedure.guaranteeNote;
  const origin =
    guarantee.publishedEur != null
      ? `L’annonce indique ${formatPrice(guarantee.publishedEur)}`
      : `Calculé sur ${guarantee.rateRead ? "le taux indiqué dans l’annonce" : "la règle légale"}`;
  return `${origin} : ${guaranteeCheck(guarantee)} dans ${conditions}.`;
}

function participationSteps(procedure: SaleProcedurePresentation, guarantee: SaleGuarantee | null) {
  if (procedure.venueType === "tribunal" && saleProcedureIsConfirmed(procedure)) {
    return [
      {
        title: "Choisir l’avocat compétent",
        detail:
          procedure.eligibleBar ?? "Vérifier le barreau du tribunal avant de mandater l’avocat.",
      },
      {
        title: "Faire relire le dossier",
        detail: "Valider occupation, frais, garantie, clauses et pouvoir avec l’avocat.",
      },
      {
        title: "Remettre le mandat et la garantie",
        detail: `${guaranteeLabel(procedure, guarantee)} selon les instructions exactes du cahier des conditions de vente.`,
      },
      {
        title: "L’avocat porte les enchères",
        detail: "Fixer par écrit un plafond qui intègre prix, frais, occupation et travaux.",
      },
    ];
  }
  if (procedure.venueType === "notary" && saleProcedureIsConfirmed(procedure)) {
    return [
      {
        title: "Consulter le cahier des charges",
        detail:
          "Vérifier les modalités propres à la séance, les frais et la surenchère éventuelle.",
      },
      {
        title: "Sécuriser le financement",
        detail:
          procedure.coolingOffPeriod === false && procedure.financingCondition === false
            ? "Aucun délai de rétractation ni condition suspensive de financement n'est prévu dans ce dossier."
            : "Vérifier les conditions de financement et de rétractation dans le cahier des charges.",
      },
      {
        title: "Préparer la consignation",
        detail: guaranteeLabel(procedure, guarantee),
      },
      {
        title: "S’enregistrer et enchérir",
        detail: `${participationModeLabel(procedure.participationMode)} selon les instructions du notaire.`,
      },
    ];
  }
  if (procedure.venueType === "state") {
    return [
      {
        title: "Consulter l'annonce officielle",
        detail: `Identifier le service vendeur et le mode de cession : ${stateSaleMethodLabel(procedure).toLowerCase()}.`,
      },
      {
        title: "Vérifier les conditions de candidature",
        detail:
          "Lire les pièces demandées, les critères de recevabilité, les frais et les visites annoncées.",
      },
      {
        title: "Préparer le dossier et le financement",
        detail:
          "Confirmer auprès du service vendeur le dépôt éventuel, son bénéficiaire et les délais.",
      },
      {
        title: "Suivre la procédure publiée",
        detail: "Respecter la date limite et le canal de dépôt indiqués par la source officielle.",
      },
    ];
  }
  return [
    {
      title: "Attendre la qualification vérifiée",
      detail: "Immojudis contrôle le lieu, l’organisateur et les règles applicables.",
    },
    {
      title: "Consulter les conditions de vente",
      detail:
        "Ne verser aucune garantie tant que son montant et son bénéficiaire ne sont pas confirmés.",
    },
    {
      title: "Sécuriser le financement",
      detail: "Préparer le budget complet avant de prendre un engagement.",
    },
    {
      title: "Vérifier la mise à jour",
      detail: "Contrôler les éventuels reports ou changements publiés avant la vente.",
    },
  ];
}

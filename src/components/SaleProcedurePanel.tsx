import ArrowUpRight from "lucide-react/dist/esm/icons/arrow-up-right.js";
import CalendarClock from "lucide-react/dist/esm/icons/calendar-clock.js";
import CircleAlert from "lucide-react/dist/esm/icons/circle-alert.js";
import FileCheck2 from "lucide-react/dist/esm/icons/file-check-2.js";
import Landmark from "lucide-react/dist/esm/icons/landmark.js";
import MapPin from "lucide-react/dist/esm/icons/map-pin.js";
import Scale from "lucide-react/dist/esm/icons/scale.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import WalletCards from "lucide-react/dist/esm/icons/wallet-cards.js";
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
import listingStyles from "@/components/sale-detail/SaleListing.module.css";
import { SaleProcedureBadge } from "@/components/SaleProcedureBadge";

export function SaleProcedureSummary({
  sale,
  showBadge = true,
}: {
  sale: AuctionSale;
  showBadge?: boolean;
}) {
  const procedure = getSaleProcedure(sale);
  return (
    <section aria-label="Cette vente en clair" className={listingStyles.section}>
      <h3 className={listingStyles.heading}>Cette vente en clair</h3>
      <div className={listingStyles.card}>
        {showBadge ? (
          <div className="mb-4">
            <SaleProcedureBadge procedure={procedure} />
          </div>
        ) : null}
        <dl className={listingStyles.rows}>
          <div className={listingStyles.row}>
            <dt>{procedure.venueType === "state" ? "Mode de cession" : "Cadre juridique"}</dt>
            <dd>
              {procedure.venueType === "state"
                ? stateSaleMethodLabel(procedure)
                : saleLegalFrameworkLabel(procedure.legalFramework)}
            </dd>
          </div>
          <div className={listingStyles.row}>
            <dt>Participation</dt>
            <dd>{participationModeLabel(procedure.participationMode)}</dd>
          </div>
          {procedure.venueType !== "state" ? (
            <div className={listingStyles.row}>
              <dt>Représentation</dt>
              <dd>{lawyerRequirementLabel(procedure)}</dd>
            </div>
          ) : null}
        </dl>
        <a href="#participation" className={`${listingStyles.textLink} mt-3`}>
          Voir les démarches et conditions de cette vente
        </a>
      </div>
    </section>
  );
}

export function SaleProcedurePanel({ sale }: { sale: AuctionSale }) {
  const procedure = getSaleProcedure(sale);
  const guarantee = saleGuarantee(sale);
  const steps = participationSteps(procedure, guarantee);
  const verificationTone = verificationClasses(procedure.verificationStatus);

  return (
    <section
      id="participation"
      className="@container mt-8 scroll-mt-2 overflow-hidden wrap-break-word rounded-[20px] border border-slate-200 bg-white"
      aria-labelledby="sale-procedure-title"
    >
      <div className="border-b border-slate-200 bg-slate-50/60 px-5 py-6 sm:px-7 lg:px-8">
        <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start @3xl:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-md bg-brand-navy text-white">
              {procedure.venueType === "tribunal" || procedure.venueType === "state" ? (
                <Landmark className="h-6 w-6" aria-hidden />
              ) : (
                <Scale className="h-6 w-6" aria-hidden />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-gold-text">Organisation de la vente</p>
              <h3
                id="sale-procedure-title"
                className="mt-1 text-2xl font-semibold leading-tight text-brand-navy"
              >
                {saleVenueLabel(procedure.venueType)}
              </h3>
              <p className="mt-2 max-w-3xl text-sm leading-relaxed text-brand-navy/75 sm:text-base">
                {procedure.venueType === "state"
                  ? `Mode de cession : ${stateSaleMethodLabel(procedure)}. Vérifiez les conditions publiées par le service vendeur avant toute démarche.`
                  : `${lawyerRequirementLabel(procedure)}. Immojudis réunit ici les démarches, délais et justificatifs utiles pour participer.`}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-2 @3xl:max-w-xs">
            <span
              className={`inline-flex w-fit shrink-0 items-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold ${verificationTone}`}
            >
              {procedure.verificationStatus === "conflict" ? (
                <CircleAlert className="h-4 w-4" aria-hidden />
              ) : (
                <ShieldCheck className="h-4 w-4" aria-hidden />
              )}
              {saleVerificationLabel(procedure.verificationStatus)}
            </span>
            <p className="max-w-sm text-xs leading-relaxed text-ink-soft">
              {saleVerificationExplanation(procedure.verificationStatus)}
            </p>
          </div>
        </div>
      </div>

      <div className="grid gap-0 @4xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,0.85fr)]">
        <div className="@container p-5 sm:p-7 @4xl:border-r @4xl:border-brand-navy/10 lg:p-8">
          <h4 className="font-display text-2xl font-semibold text-brand-navy">
            Ce que cela change pour vous
          </h4>
          <div className="mt-5 grid gap-3 @md:grid-cols-2">
            {procedure.venueType === "state" ? (
              <ProcedureFact
                icon={Landmark}
                label="Mode de cession"
                value={stateSaleMethodLabel(procedure)}
                detail="La procédure exacte et les critères de recevabilité figurent dans l'annonce officielle."
              />
            ) : (
              <ProcedureFact
                icon={Scale}
                label="Représentation"
                value={lawyerRequirementLabel(procedure)}
                detail={procedure.eligibleBar ?? procedure.lawyerNote}
              />
            )}
            <ProcedureFact
              icon={WalletCards}
              label={guaranteeFactLabel(procedure.venueType)}
              value={guaranteeLabel(procedure, guarantee)}
              detail={guaranteeDetail(procedure, guarantee)}
            />
            <ProcedureFact
              icon={CalendarClock}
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
                icon={FileCheck2}
                label={<Terme terme="surenchere">Surenchère</Terme>}
                value={overbidLabel(procedure)}
                detail={procedure.overbidNote}
              />
            ) : (
              <ProcedureFact
                icon={FileCheck2}
                label="Dossier officiel"
                value="Conditions à consulter"
                detail="Vérifiez le calendrier, les pièces à remettre et les frais propres à cette cession."
              />
            )}
          </div>

          <div className="mt-5 rounded-md border border-brand-navy/10 bg-background p-4">
            <div className="grid gap-3 @md:grid-cols-2">
              <CompactFact
                label={procedure.venueType === "state" ? "Service vendeur" : "Lieu / organisme"}
                value={
                  procedure.venueType === "state"
                    ? (procedure.organizerName ?? procedure.venueName ?? "À confirmer")
                    : (procedure.venueName ?? "À confirmer")
                }
              />
              <CompactFact
                label="Mode de participation"
                value={participationModeLabel(procedure.participationMode)}
              />
              <CompactFact
                label="Cadre juridique"
                value={saleLegalFrameworkLabel(procedure.legalFramework)}
              />
              {procedure.venueType !== "state" ? (
                <CompactFact
                  label="Rétractation"
                  value={
                    procedure.coolingOffPeriod === false
                      ? "Aucun délai de rétractation"
                      : "À confirmer"
                  }
                />
              ) : null}
            </div>
            {procedure.venueAddress ? (
              <p className="mt-3 flex items-start gap-2 border-t border-brand-navy/10 pt-3 text-sm text-brand-navy/75">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gold-text" aria-hidden />
                {procedure.venueAddress}
              </p>
            ) : null}
          </div>
        </div>

        <div className="border-t border-brand-navy/10 p-5 sm:p-7 @4xl:border-t-0 lg:p-8">
          <h4 className="font-display text-2xl font-semibold text-brand-navy">
            Votre parcours de participation
          </h4>
          <ol className="mt-5 space-y-4">
            {steps.map((step, index) => (
              <li key={step.title} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-gold-soft text-xs font-semibold text-white">
                  {index + 1}
                </span>
                <div>
                  <p className="text-sm font-semibold text-brand-navy">{step.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-brand-navy/75">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>

          {procedure.organizerName || procedure.organizerContact ? (
            <div className="mt-6 rounded-md border border-gold/25 bg-surface p-4">
              <p className="text-xs font-semibold text-brand-navy/75">Contact de la vente</p>
              <p className="mt-2 font-semibold text-brand-navy">
                {procedure.organizerName ?? "Coordonnées disponibles"}
              </p>
              {procedure.organizerContact ? (
                <p className="mt-1 break-words text-sm text-brand-navy/75">
                  {procedure.organizerContact}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <VerificationDetails procedure={procedure} />
    </section>
  );
}

function ProcedureFact({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: typeof Scale;
  label: ReactNode;
  value: string;
  detail: string;
}) {
  return (
    <dl className="rounded-md border border-brand-navy/10 p-4">
      <dt className="flex items-center gap-2 text-xs font-semibold text-brand-navy/75">
        <Icon className="h-4 w-4 text-gold-text" aria-hidden />
        {label}
      </dt>
      <dd className="mt-3 text-base font-semibold leading-snug text-brand-navy">{value}</dd>
      <dd className="mt-2 text-xs leading-relaxed text-brand-navy/75">{detail}</dd>
    </dl>
  );
}

function CompactFact({ label, value }: { label: string; value: string }) {
  return (
    <dl>
      <dt className="text-xs font-semibold text-brand-navy/75">{label}</dt>
      <dd className="mt-1 text-sm font-semibold text-brand-navy">{value}</dd>
    </dl>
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
    <details className="group border-t border-brand-navy/10 bg-surface-muted px-5 py-4 sm:px-7 lg:px-8">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-brand-navy">
        <span className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-gold-text" aria-hidden />
          Vérification Immojudis
          {listedSources.length
            ? ` · ${listedSources.length} source${listedSources.length > 1 ? "s" : ""}`
            : null}
        </span>
        <span className="text-xs font-normal text-brand-navy/75">
          {procedure.verifiedAt
            ? `contrôlé ${formatDateTime(procedure.verifiedAt)}`
            : "date à confirmer"}
        </span>
      </summary>
      <div className="mt-4 grid gap-5 border-t border-brand-navy/10 pt-4 @2xl:grid-cols-2">
        {/* Without the Analyse offer the listing source is not served: without any other source,
            the column is left out rather than shown empty. */}
        {listedSources.length ? (
          <div>
            <p className="text-xs font-semibold text-brand-navy/75">Sources contrôlées</p>
            <ul className="mt-3 space-y-2">
              {listedSources.map((source) => (
                <li key={source.key}>
                  {source.href ? (
                    <a
                      href={source.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-start gap-2 text-sm font-semibold text-brand-navy underline decoration-gold/45 underline-offset-4 hover:text-gold-text"
                    >
                      <span>{source.label}</span>
                      <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    </a>
                  ) : (
                    <span className="text-sm font-semibold text-brand-navy">{source.label}</span>
                  )}
                  {source.sourceName && source.sourceName !== source.label ? (
                    <p className="mt-0.5 text-xs text-brand-navy/75">{source.sourceName}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div>
          <p className="text-xs font-semibold text-brand-navy/75">Points encore ouverts</p>
          {procedure.issues.length ? (
            <ul className="mt-3 space-y-2 text-sm leading-relaxed text-brand-navy/75">
              {procedure.issues.map((issue) => (
                <li key={issue} className="flex gap-2">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                  {issue}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-emerald-800">
              <ShieldCheck className="h-4 w-4" aria-hidden />
              Aucun conflit détecté sur le mode de vente publié.
            </p>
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

function verificationClasses(status: SaleVerificationStatus): string {
  if (status === "cross_checked" || status === "verified") {
    return "border-emerald-200 bg-emerald-50 text-emerald-900";
  }
  if (status === "conflict") return "border-red-200 bg-red-50 text-red-900";
  return "border-amber-200 bg-amber-50 text-amber-950";
}

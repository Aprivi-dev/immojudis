import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NotFoundError } from "@/lib/api-errors";
import { getSharedPropertyReport } from "@/lib/property-reports";
import { ReportSourceChangedError } from "@/lib/property-report/source-integrity";
import {
  SharedReportUnavailableError,
  type SharedReportUnavailableReason,
} from "@/lib/property-report/share-unavailable";
import { SharedReportSignup } from "@/components/SharedReportSignup";
import { StatusPage } from "@/components/StatusPage";
import { PageShell } from "@/components/PageShell";
import { Notice, buttonClasses } from "@/components/ui/primitives";
import {
  formatCompactAddress,
  formatDate,
  formatNumber,
  formatPrice,
  formatPricePerM2,
  formatStartingPrice,
} from "@/lib/format";
import { reportSaleSchedule } from "@/lib/report-sale-schedule";
import { describeReportSimulation, isCurrentReportSimulation } from "@/lib/report-simulation";
import { asRecord, numberValue, stringOrNumberValue, stringValue } from "@/lib/guards";
import { cn } from "@/lib/utils";
import { counted } from "@/lib/format/counted";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { reportIndicativeNotice, reportWording } from "@/lib/property-report/report-wording";
import { RentSourceNotice } from "@/components/RentSourceNotice";
import { unreliableEstimateNotes } from "@/lib/property-report/market-snapshot-reading";
import { reportRentReference } from "@/lib/property-report/rent-notice";
import {
  formatReportMarketGap,
  formatReportPercent,
  formatRenovationBudgetRange,
  normalizeCadastralReferences,
  normalizeNearbyCategoryLabels,
  formatReportQuantity,
  normalizeStringList,
  normalizeValuationRiskFlags,
  opportunityScoreLabel,
  reportPresumedSurfaceNote,
  reportSurfaceLabel,
} from "@/lib/property-report/serialization";
import { reportGuarantee, reportGuaranteeText } from "@/lib/property-report/financing-dossier";
import {
  activeComparableLines,
  audienceChecklistLines,
  demographicSignalLines,
  dpeSourceLabel,
  evidenceLines,
  legalAttentionLines,
  locationQualityLabel,
  marketComparableLines,
  neighborhoodSignalLines,
  renovationPriorityLabel,
  urbanPlanningLines,
  valuationCheckpointLines,
} from "@/lib/property-report/shared-report-view";
import { rentabilityLabel } from "@/lib/profitability";

type PageParams = {
  params: Promise<{ token: string }>;
};

export const metadata: Metadata = {
  title: "Rapport partagé",
  robots: {
    index: false,
    follow: false,
  },
};

/**
 * Ce que la page dit d'un lien fermé, selon la vraie raison. Le rapport n'est pas supprimé quand
 * l'offre de son propriétaire prend fin : le texte le dit, et dit ce que le destinataire peut faire.
 */
const UNAVAILABLE_REASON_TEXT: Record<SharedReportUnavailableReason, string> = {
  expired:
    "Ce lien a expiré : la personne qui vous l’a transmis l’avait limité dans le temps. Vous pouvez lui demander un nouveau lien.",
  owner_plan_ended:
    "Ce lien ne s’ouvre plus parce que l’offre de la personne qui vous l’a transmis a pris fin : le partage de rapports en fait partie. Le rapport n’est pas supprimé de son compte ; elle pourra de nouveau le partager si elle retrouve l’accès, ou vous l’envoyer autrement.",
};

export default async function SharedReportPage({ params }: PageParams) {
  const { token } = await params;
  const report = await getSharedPropertyReport({ token }).catch((error: unknown) => {
    if (
      error instanceof ReportSourceChangedError ||
      error instanceof SharedReportUnavailableError
    ) {
      return error;
    }
    // Lien inconnu, révoqué ou vente retirée : 404. Toute autre erreur (base indisponible, délai,
    // configuration) remonte à la page d'erreur et au suivi d'erreurs (`instrumentation.ts`).
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  if (report instanceof SharedReportUnavailableError) {
    return (
      <StatusPage
        note="Rapport partagé"
        title="Ce rapport n’est plus partagé"
        description={UNAVAILABLE_REASON_TEXT[report.reason]}
      >
        <p className="mt-3 text-lg leading-relaxed text-pretty">
          Immojudis aide à préparer l’achat d’un bien vendu aux enchères. Vous pouvez voir à quoi
          ressemble une analyse sur un exemple fictif.
        </p>
        <Link href="/annonce-exemple" className={buttonClasses({ size: "lg", className: "mt-6" })}>
          Voir une analyse exemple
        </Link>
        <SharedReportSignup state="unavailable" />
      </StatusPage>
    );
  }
  if (report instanceof ReportSourceChangedError) {
    return (
      <StatusPage
        note="Rapport partagé"
        title="Rapport à actualiser"
        description="Les données de cette analyse ne peuvent plus être confirmées. Demandez à la personne qui vous a transmis ce lien de sauvegarder une nouvelle analyse depuis l’annonce, puis de vous partager le lien actualisé."
      />
    );
  }

  const sale = report.sale;
  const analysis = report.analysis;
  const valueEstimate = asRecord(analysis.valueEstimate);
  const marketComparables = asRecord(analysis.marketComparablesAnalysis);
  const retainedComparables = marketComparableLines(marketComparables.retainedComparables);
  const addressHistory = marketComparableLines(marketComparables.addressHistory);
  const marketComparablesActions = normalizeStringList(marketComparables.nextActions);
  const valuationAudit = asRecord(analysis.valuationAudit);
  const valuationCheckpoints = valuationCheckpointLines(valuationAudit.checkpoints);
  const valuationActions = normalizeStringList(valuationAudit.nextActions);
  const valuationRiskFlags = normalizeValuationRiskFlags(valuationAudit.riskFlags);
  const valuationLimitations = normalizeStringList(valuationAudit.limitations);
  const opportunity = asRecord(analysis.opportunity);
  // Vente refusée (droit partiel) : ni prix ni échantillon à attendre, la raison à leur place.
  const refused =
    typeof opportunity.marketRefusal === "string"
      ? unreliableEstimateNotes(opportunity.marketRefusal).gap
      : null;
  const rentabilityScore = asRecord(opportunity.rentabilityScore);
  // Libellés recalculés depuis le score : un rapport enregistré avant le 08/11/2026 porte encore
  // « Très rentable à confirmer » ou « Très favorable » dans son instantané.
  const opportunityScore = numberValue(opportunity.score);
  const apparentDiscountPct = numberValue(opportunity.apparentDiscountPct);
  const rentabilityScoreValue = numberValue(rentabilityScore.score);
  const acquisitionCosts = asRecord(opportunity.acquisitionCosts);
  const presumedSurfaceNote = reportPresumedSurfaceNote(sale);
  const rentReference = reportRentReference(opportunity.rentReference);
  const legalAttentionPoints = Array.isArray(analysis.legalAttentionPoints)
    ? analysis.legalAttentionPoints
    : [];
  const sourceTrace = report.sourceTrace;
  const limitations = report.limitations;
  const cadastral = asRecord(analysis.cadastralAnalysis);
  const cadastralReferences = normalizeCadastralReferences(cadastral.references);
  const landSurfaceM2 = numberValue(cadastral.landSurfaceM2);
  const cadastralActions = normalizeStringList(cadastral.nextActions);
  const cadastralSources = normalizeStringList(cadastral.sources);
  const nearbyServices = asRecord(analysis.nearbyServices);
  const nearbyCategories = normalizeNearbyCategoryLabels(nearbyServices.categories);
  const nearbyActions = normalizeStringList(nearbyServices.nextActions);
  const demographicAnalysis = asRecord(analysis.demographicAnalysis);
  const demographicSignals = demographicSignalLines(demographicAnalysis.signals);
  const demographicActions = normalizeStringList(demographicAnalysis.nextActions);
  const demographicMissingData = normalizeStringList(demographicAnalysis.missingData);
  const demographicLimitations = normalizeStringList(demographicAnalysis.limitations);
  const occupancyAnalysis = asRecord(analysis.occupancyAnalysis);
  const occupancyEvidence = evidenceLines(occupancyAnalysis.evidence);
  const occupancyActions = normalizeStringList(occupancyAnalysis.nextActions);
  const auctionCostAnalysis = asRecord(analysis.auctionCostAnalysis);
  const auctionCostSignals = normalizeStringList(auctionCostAnalysis.sourceFeeSignals);
  const auctionCostActions = normalizeStringList(auctionCostAnalysis.nextActions);
  const consignation = asRecord(auctionCostAnalysis.consignation);
  const legalAttentionAnalysis = asRecord(analysis.legalAttentionAnalysis);
  const legalAttentionItems = legalAttentionLines(legalAttentionAnalysis.items);
  const legalAttentionActions = normalizeStringList(legalAttentionAnalysis.nextActions);
  const urbanPlanningAnalysis = asRecord(analysis.urbanPlanningAnalysis);
  const urbanPlanningItems = urbanPlanningLines(urbanPlanningAnalysis.items);
  const urbanPlanningActions = normalizeStringList(urbanPlanningAnalysis.nextActions);
  const urbanPlanningMissingChecks = normalizeStringList(urbanPlanningAnalysis.missingChecks);
  const urbanPlanningLimitations = normalizeStringList(urbanPlanningAnalysis.limitations);
  const dpe = asRecord(analysis.dpe);
  const dpeEvidence = evidenceLines(dpe.evidence);
  const dpeActions = normalizeStringList(dpe.nextActions);
  const renovationAnalysis = asRecord(analysis.renovationAnalysis);
  const renovationEvidence = evidenceLines(renovationAnalysis.evidence);
  const renovationActions = normalizeStringList(renovationAnalysis.nextActions);
  const renovationBudgetRange = formatRenovationBudgetRange(
    asRecord(renovationAnalysis.budgetRange),
  );
  const streetFacadeAnalysis = asRecord(analysis.streetFacadeAnalysis);
  const streetFacadeActions = normalizeStringList(streetFacadeAnalysis.nextActions);
  const streetFacadeLimitations = normalizeStringList(streetFacadeAnalysis.limitations);
  const streetLevelUrl = safeExternalHttpUrl(streetFacadeAnalysis.streetLevelUrl);
  const aerial3dUrl = safeExternalHttpUrl(streetFacadeAnalysis.aerial3dUrl);
  const mapUrl = safeExternalHttpUrl(streetFacadeAnalysis.mapUrl);
  const neighborhoodAnalysis = asRecord(analysis.neighborhoodAnalysis);
  const neighborhoodDimensions = normalizeStringList(neighborhoodAnalysis.dimensions);
  const neighborhoodSignals = neighborhoodSignalLines(neighborhoodAnalysis.signals);
  const neighborhoodActions = normalizeStringList(neighborhoodAnalysis.nextActions);
  const activeComparablesAnalysis = asRecord(analysis.activeComparablesAnalysis);
  const activeComparableItems = activeComparableLines(activeComparablesAnalysis.items);
  const activeComparableActions = normalizeStringList(activeComparablesAnalysis.nextActions);
  const audienceReadinessAnalysis = asRecord(analysis.audienceReadinessAnalysis);
  const audienceChecklistItems = audienceChecklistLines(audienceReadinessAnalysis.checklist);
  const audienceReadinessActions = normalizeStringList(audienceReadinessAnalysis.nextActions);
  const ceiling = asRecord(report.ceiling);
  const personalSimulation = describeReportSimulation(ceiling.personalSimulation);
  // Vocabulaire du régime du plafond : « mise à prix » et « enchère », ou « première offre possible »
  // et « offre » pour une vente notariale interactive.
  const wording = reportWording(ceiling.regime);
  const estimatedFeeLabels = Array.isArray(ceiling.estimatedFees)
    ? ceiling.estimatedFees.filter((fee): fee is string => typeof fee === "string")
    : [];

  return (
    <PageShell
      title={report.title}
      // Le destinataire du lien n'a pas accepté les CGU : l'avertissement vient avant les chiffres.
      description={<p>{reportIndicativeNotice(report.generatedAt)}</p>}
      meta={
        <>
          Rapport partagé Immojudis
          <br />
          Mis à jour le {formatDate(report.updatedAt)} · partagé le{" "}
          {report.sharedAt ? formatDate(report.sharedAt) : "date inconnue"}
        </>
      }
    >
      <article>
        <section className="grid gap-x-10 border-b border-rule pb-12 sm:grid-cols-2 lg:grid-cols-4 [&:not(:first-of-type)]:pt-12">
          <SharedMetric
            label="Localisation"
            value={formatCompactAddress(
              [sale.address, sale.city, sale.department].map(stringValue),
            )}
          />
          <SharedMetric
            label={wording.venueLabel}
            value={stringOrNumberValue(sale.tribunal, "À confirmer")}
          />
          {reportSaleSchedule(sale).map(({ label, value }) => (
            <SharedMetric key={label} label={label} value={value} />
          ))}
          <SharedMetric
            label={wording.audiencePreparation}
            value={stringOrNumberValue(audienceReadinessAnalysis.summary, "À compléter")}
          />
          <SharedMetric
            label={wording.referencePrice}
            value={formatStartingPrice(numberValue(sale.startingPrice))}
          />
          <SharedMetric
            label="Occupation"
            value={stringOrNumberValue(
              occupancyAnalysis.summary,
              stringOrNumberValue(sale.occupancy, "À vérifier"),
            )}
          />
          <SharedMetric label="Type" value={stringOrNumberValue(sale.propertyType, "Bien")} />
          <SharedMetric label="Surface" value={reportSurfaceLabel(sale) ?? "À confirmer"} />
        </section>

        <section className="grid gap-x-10 border-b border-rule pb-12 sm:grid-cols-2 lg:grid-cols-4 [&:not(:first-of-type)]:pt-12">
          <SharedMetric
            label="Prix/m² médian"
            value={
              valueEstimate.medianPricePerM2
                ? formatPricePerM2(numberValue(valueEstimate.medianPricePerM2))
                : (refused ?? "À compléter")
            }
          />
          {/* Repli sur la médiane DVF agrégée : la médiane, son échelle et ses ventes, sans échantillon de
              ventes comparables (n° 50). */}
          {typeof valueEstimate.aggregateMedianNote === "string" ? (
            <SharedMetric label="Médiane DVF agrégée" value={valueEstimate.aggregateMedianNote} />
          ) : (
            <SharedMetric
              label="Échantillon DVF"
              value={
                refused ??
                formatReportQuantity(valueEstimate.sampleSize, "vente comparable", NOT_COMPUTED)
              }
            />
          )}
          <SharedMetric
            label={stringOrNumberValue(ceiling.label, wording.ceilingLabel)}
            value={
              ceiling.available
                ? formatPrice(numberValue(ceiling.maxBid))
                : stringOrNumberValue(ceiling.reason, "Plafond indisponible")
            }
          />
          <SharedMetric
            label="Qualité estimation"
            value={stringOrNumberValue(
              marketComparables.confidenceLabel,
              stringOrNumberValue(valueEstimate.qualityLabel, "Fragile"),
            )}
          />
          <SharedMetric
            label="Audit estimation"
            value={stringOrNumberValue(valuationAudit.summary, "Audit estimation à construire")}
          />
          <SharedMetric
            label="Analyse quartier"
            value={stringOrNumberValue(neighborhoodAnalysis.summary, "Quartier à qualifier")}
          />
          <SharedMetric
            label="Analyse démographique"
            value={stringOrNumberValue(
              demographicAnalysis.summary,
              "Données démographiques à enrichir",
            )}
          />
          <SharedMetric
            label="Comparables en vente"
            value={stringOrNumberValue(activeComparablesAnalysis.summary, "À rechercher")}
          />
        </section>

        {ceiling.available === true &&
        (ceiling.reserveNotice || ceiling.scopeNote || estimatedFeeLabels.length > 0) ? (
          <section
            className="border-b border-rule py-9 leading-relaxed"
            aria-label="Réserves sur le plafond"
          >
            {typeof ceiling.reserveNotice === "string" ? (
              <p className="font-semibold">{ceiling.reserveNotice}</p>
            ) : null}
            {typeof ceiling.scopeNote === "string" ? (
              <p className="mt-2 text-ink-soft">{ceiling.scopeNote}</p>
            ) : null}
            {estimatedFeeLabels.length > 0 ? (
              <p className="mt-2 text-ink-soft">
                Frais estimés, à confirmer : {estimatedFeeLabels.join(", ")}.
              </p>
            ) : null}
          </section>
        ) : null}

        {personalSimulation ? (
          <ReportSection title="Scénario personnel sauvegardé">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              {personalSimulation.map(([label, value]) => (
                <SharedMetric key={label} label={label} value={value} />
              ))}
              <SharedMetric
                label="Marge de sécurité"
                value={formatReportPercent(ceiling.safetyDiscountPct)}
              />
              <SharedMetric
                label="Base retenue"
                value={stringOrNumberValue(ceiling.basisLabel, "À confirmer")}
              />
              <SharedMetric
                label={
                  isCurrentReportSimulation(ceiling.personalSimulation)
                    ? `Coût complet à la ${wording.referencePriceLower}`
                    : "Coût complet au prix simulé"
                }
                value={
                  typeof acquisitionCosts.totalCost === "number"
                    ? formatPrice(acquisitionCosts.totalCost)
                    : "À confirmer"
                }
              />
            </div>
          </ReportSection>
        ) : null}

        {marketComparables.available ? (
          <ReportSection title="Comparables DVF">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(marketComparables.summary, "Comparables à compléter")}
              />
              <SharedMetric
                label="Mode"
                value={stringOrNumberValue(marketComparables.comparableModeLabel, "À confirmer")}
              />
              <SharedMetric
                label="Fenêtre surface"
                value={stringOrNumberValue(marketComparables.surfaceWindowLabel, "À confirmer")}
              />
              <SharedMetric
                label="Fourchette"
                value={stringOrNumberValue(marketComparables.priceRangeLabel, "À confirmer")}
              />
            </div>
            <SharedList items={retainedComparables} limit={5} />
            {addressHistory.length ? (
              <div className="mt-7">
                <h3 className="font-sans font-semibold">Historique adresse</h3>
                <ul className={LIST}>
                  {addressHistory.slice(0, 3).map((row, index) => (
                    <li key={`${index}-${row}`}>{row}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <SharedList items={marketComparablesActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {valuationAudit.available || valuationCheckpoints.length ? (
          <ReportSection title="Audit de valorisation">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(valuationAudit.summary, "Audit estimation à construire")}
              />
              <SharedMetric
                label="Niveau"
                value={stringOrNumberValue(valuationAudit.confidenceLabel, "À vérifier")}
              />
              <SharedMetric
                label="Score"
                value={formatKnownCount(valuationAudit.score, "/100", NOT_COMPUTED)}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  valuationAudit.decisionImpact,
                  "Estimation à recouper avant plafond",
                )}
              />
            </div>
            <SharedList items={valuationCheckpoints} limit={8} />
            {valuationRiskFlags.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                Points à risque : {valuationRiskFlags.slice(0, 5).join(" · ")}
              </p>
            ) : null}
            <SharedList items={valuationActions} limit={4} muted />
            {valuationLimitations.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                {valuationLimitations.slice(0, 2).join(" · ")}
              </p>
            ) : null}
          </ReportSection>
        ) : null}

        {activeComparablesAnalysis.available ? (
          <ReportSection title="Biens comparables en vente">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(
                  activeComparablesAnalysis.summary,
                  "Comparables à rechercher",
                )}
              />
              <SharedMetric
                label="Périmètre"
                value={stringOrNumberValue(activeComparablesAnalysis.scopeLabel, "À confirmer")}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(activeComparablesAnalysis.confidenceLabel, "À vérifier")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  activeComparablesAnalysis.decisionImpact,
                  "À croiser avec le plafond",
                )}
              />
            </div>
            <SharedList items={activeComparableItems} limit={5} />
            <SharedList items={activeComparableActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {audienceReadinessAnalysis.available ? (
          <ReportSection title={wording.audiencePreparation}>
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(
                  audienceReadinessAnalysis.summary,
                  "Préparation à compléter",
                )}
              />
              <SharedMetric
                label="Urgence"
                value={stringOrNumberValue(
                  audienceReadinessAnalysis.urgencyLabel,
                  "Date à confirmer",
                )}
              />
              <SharedMetric
                label="Progression"
                value={formatKnownCount(audienceReadinessAnalysis.progressPct, " %", NOT_COMPUTED)}
              />
              <SharedMetric
                label="Points prioritaires"
                value={formatKnownCount(
                  audienceReadinessAnalysis.highPriorityOpenCount,
                  "",
                  NOT_COMPUTED,
                )}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  audienceReadinessAnalysis.decisionImpact,
                  `À arbitrer ${wording.beforeBid}`,
                )}
              />
              <SharedMetric
                label="Visites"
                value={counted(
                  normalizeStringList(audienceReadinessAnalysis.visitDates).length,
                  "mention",
                )}
              />
            </div>
            <SharedList items={audienceChecklistItems} limit={8} />
            <SharedList items={audienceReadinessActions} limit={4} muted />
          </ReportSection>
        ) : null}

        <section className="grid gap-x-10 border-b border-rule pb-12 sm:grid-cols-2 lg:grid-cols-4 [&:not(:first-of-type)]:pt-12">
          {/* Valeur estimée, écart et rendement calculés sur une surface présumée : dit avant les chiffres. */}
          {presumedSurfaceNote ? (
            <p className="py-4 leading-relaxed text-ink-soft sm:col-span-2 lg:col-span-4">
              {presumedSurfaceNote}
            </p>
          ) : null}
          <SharedMetric
            label="Score du dossier"
            value={
              opportunityScore != null
                ? `${opportunityScore}/100 · ${opportunityScoreLabel(opportunityScore)}`
                : "À compléter"
            }
          />
          {/* Comme le PDF : sans pourcentage, la phrase qui dit pourquoi (estimation non fiable, bien
              occupé, écart non significatif). */}
          <SharedMetric
            label="Écart avec le marché"
            value={
              apparentDiscountPct != null
                ? formatReportMarketGap(apparentDiscountPct)
                : stringOrNumberValue(opportunity.apparentDiscountNote, NOT_COMPUTED)
            }
          />
          <SharedMetric
            label="Valeur médiane estimée"
            value={formatComputedPrice(
              opportunity.estimatedMarketValue,
              stringOrNumberValue(opportunity.estimatedMarketValueNote, NOT_COMPUTED),
            )}
          />
          <SharedMetric
            label={
              rentReference
                ? "Rendement brut potentiel, charges comprises"
                : "Rendement brut potentiel"
            }
            value={formatComputedPercent(opportunity.grossYieldPct)}
          />
          <SharedMetric
            label="Score rentabilité"
            value={
              rentabilityScoreValue != null
                ? `${rentabilityScoreValue}/100 · ${rentabilityLabel(rentabilityScoreValue)}`
                : typeof rentabilityScore.reason === "string"
                  ? `${NOT_COMPUTED} (${rentabilityScore.reason})`
                  : NOT_COMPUTED
            }
          />
          <SharedMetric
            label={rentReference ? "Rendement estimé, charges comprises" : "Rendement net estimé"}
            value={formatComputedPercent(rentabilityScore.netYieldPct)}
          />
          <SharedMetric
            label="Cashflow mensuel"
            value={formatComputedPrice(rentabilityScore.cashflowMonthly)}
          />
          <SharedMetric
            label="Frais estimés"
            value={stringOrNumberValue(
              auctionCostAnalysis.summary,
              formatComputedPrice(acquisitionCosts.acquisitionFeesTotal),
            )}
          />
          <SharedMetric
            label="Travaux / état"
            value={stringOrNumberValue(renovationAnalysis.summary, "À qualifier")}
          />
          <SharedMetric
            label="Coût complet"
            value={formatComputedPrice(acquisitionCosts.totalCost)}
          />
          {rentReference ? (
            <RentSourceNotice
              reference={rentReference}
              className="pt-4 text-sm text-ink-soft sm:col-span-2 lg:col-span-4"
            />
          ) : null}
        </section>

        <section className="grid gap-x-10 border-b border-rule pb-12 sm:grid-cols-2 lg:grid-cols-4 [&:not(:first-of-type)]:pt-12">
          <SharedMetric
            label="Cadastre"
            value={stringOrNumberValue(
              cadastral.summary,
              cadastral.available ? "Repère disponible" : "Référence cadastrale à confirmer",
            )}
          />
          <SharedMetric
            label="DPE / diagnostics"
            value={stringOrNumberValue(
              dpe.summary,
              dpe.available ? stringOrNumberValue(dpe.class, "Diagnostic repéré") : "À rechercher",
            )}
          />
          <SharedMetric
            label="Urbanisme / permis"
            value={stringOrNumberValue(
              urbanPlanningAnalysis.summary,
              "Urbanisme, permis et servitudes à vérifier",
            )}
          />
          <SharedMetric
            label="Travaux / état"
            value={stringOrNumberValue(renovationAnalysis.summary, "À qualifier")}
          />
          <SharedMetric
            label="Façade et rue"
            value={stringOrNumberValue(streetFacadeAnalysis.summary, "Localisation à confirmer")}
          />
          <SharedMetric
            label="Services de proximité"
            value={stringOrNumberValue(
              nearbyServices.summary,
              nearbyServices.available ? "Signaux repérés" : "À qualifier",
            )}
          />
          <SharedMetric
            label="Analyse du quartier"
            value={stringOrNumberValue(neighborhoodAnalysis.summary, "À qualifier")}
          />
          <SharedMetric
            label="Démographie locale"
            value={stringOrNumberValue(demographicAnalysis.summary, "Données locales à enrichir")}
          />
          <SharedMetric
            label="Documents"
            value={formatReportQuantity(analysis.documentsCount, "pièce", "Non renseigné")}
          />
          <SharedMetric label="Vues du lien" value={String(report.viewCount)} />
        </section>

        {cadastral.available ? (
          <ReportSection title="Analyse cadastrale">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(cadastral.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Surface terrain"
                value={landSurfaceM2 == null ? "À confirmer" : `${formatNumber(landSurfaceM2)} m²`}
              />
            </div>
            <SharedList items={cadastralReferences} />
            {cadastralSources.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                Sources : {cadastralSources.slice(0, 4).join(" · ")}
              </p>
            ) : null}
            <SharedList items={cadastralActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {dpe.available ? (
          <ReportSection title="DPE et diagnostics">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(dpe.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Impact"
                value={stringOrNumberValue(dpe.impactLabel, "Impact à qualifier")}
              />
              <SharedMetric
                label="Priorité travaux"
                value={renovationPriorityLabel(dpe.renovationPriority)}
              />
              <SharedMetric label="Source" value={dpeSourceLabel(dpe.source)} />
            </div>
            {/* DPE ADEME rapproché par adresse, ou écart avec l'annonce (`extractDpe`). */}
            {typeof dpe.notice === "string" && dpe.notice ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">{dpe.notice}</p>
            ) : null}
            <SharedList items={dpeEvidence} limit={4} />
            <SharedList items={dpeActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {renovationAnalysis.available ? (
          <ReportSection title="Travaux et état">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Priorité"
                value={renovationPriorityLabel(renovationAnalysis.priority)}
              />
              <SharedMetric
                label="Budget indicatif"
                value={renovationBudgetRange || "À chiffrer"}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(renovationAnalysis.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  renovationAnalysis.decisionImpact,
                  `État à confirmer ${wording.beforeBid}`,
                )}
              />
            </div>
            <SharedList items={renovationEvidence} limit={4} />
            <SharedList items={renovationActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {urbanPlanningAnalysis.status || urbanPlanningMissingChecks.length ? (
          <ReportSection title="Urbanisme, permis et servitudes">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(
                  urbanPlanningAnalysis.summary,
                  "Urbanisme, permis et servitudes à vérifier",
                )}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(urbanPlanningAnalysis.confidenceLabel, "À vérifier")}
              />
              <SharedMetric
                label="Contrôles manquants"
                value={counted(urbanPlanningMissingChecks.length, "point")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  urbanPlanningAnalysis.decisionImpact,
                  `À intégrer avant ${wording.ceilingTermWithArticle}`,
                )}
              />
            </div>
            <SharedList items={urbanPlanningItems} limit={6} />
            <SharedList items={urbanPlanningMissingChecks} limit={4} muted />
            <SharedList items={urbanPlanningActions} limit={4} muted />
            {urbanPlanningLimitations.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                {urbanPlanningLimitations.slice(0, 2).join(" · ")}
              </p>
            ) : null}
          </ReportSection>
        ) : null}

        {streetFacadeAnalysis.available ? (
          <ReportSection title="Façade et rue">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(
                  streetFacadeAnalysis.summary,
                  "Localisation à confirmer",
                )}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(streetFacadeAnalysis.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Adresse"
                value={stringOrNumberValue(streetFacadeAnalysis.addressLabel, "À confirmer")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  streetFacadeAnalysis.decisionImpact,
                  `Vérifier l'environnement visible ${wording.beforeBid}`,
                )}
              />
            </div>
            {mapUrl || streetLevelUrl || aerial3dUrl ? (
              <div className="mt-4 flex flex-wrap gap-x-7">
                {streetLevelUrl ? (
                  <SharedExternalLink href={streetLevelUrl} label="Vue 3D du quartier" />
                ) : null}
                {aerial3dUrl ? <SharedExternalLink href={aerial3dUrl} label="Vue 3D" /> : null}
                {mapUrl ? <SharedExternalLink href={mapUrl} label="Carte" /> : null}
              </div>
            ) : null}
            <SharedList items={streetFacadeActions} limit={3} muted />
            {streetFacadeLimitations.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                {streetFacadeLimitations.slice(0, 2).join(" · ")}
              </p>
            ) : null}
          </ReportSection>
        ) : null}

        {neighborhoodAnalysis.available ? (
          <ReportSection title="Analyse du quartier">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(neighborhoodAnalysis.summary, "Quartier à qualifier")}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(neighborhoodAnalysis.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Marché local"
                value={stringOrNumberValue(neighborhoodAnalysis.marketPositionLabel, "À calculer")}
              />
              <SharedMetric
                label="Services"
                value={stringOrNumberValue(
                  neighborhoodAnalysis.serviceCoverageLabel,
                  "À qualifier",
                )}
              />
              <SharedMetric
                label="Localisation"
                value={stringOrNumberValue(neighborhoodAnalysis.locationQualityLabel, "À géocoder")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  neighborhoodAnalysis.decisionImpact,
                  "À intégrer avant décision",
                )}
              />
            </div>
            {neighborhoodDimensions.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                Dimensions : {neighborhoodDimensions.join(" · ")}
              </p>
            ) : null}
            <SharedList items={neighborhoodSignals} limit={5} />
            <SharedList items={neighborhoodActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {demographicAnalysis.status || demographicMissingData.length ? (
          <ReportSection title="Analyse démographique">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(
                  demographicAnalysis.summary,
                  "Données démographiques à enrichir",
                )}
              />
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(demographicAnalysis.confidenceLabel, "À vérifier")}
              />
              <SharedMetric
                label="Profil local"
                value={stringOrNumberValue(demographicAnalysis.profileLabel, "Profil à enrichir")}
              />
              <SharedMetric
                label="Demande"
                value={stringOrNumberValue(demographicAnalysis.demandLabel, "Demande à qualifier")}
              />
              <SharedMetric
                label="Données manquantes"
                value={counted(demographicMissingData.length, "point")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  demographicAnalysis.decisionImpact,
                  "À intégrer avant de figer le scénario",
                )}
              />
            </div>
            <SharedList items={demographicSignals} limit={6} />
            <SharedList items={demographicMissingData} limit={4} muted />
            <SharedList items={demographicActions} limit={4} muted />
            {demographicLimitations.length ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                {demographicLimitations.slice(0, 2).join(" · ")}
              </p>
            ) : null}
          </ReportSection>
        ) : null}

        {nearbyServices.available ? (
          <ReportSection title="Services de proximité">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(nearbyServices.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Localisation"
                value={locationQualityLabel(nearbyServices.locationQuality)}
              />
            </div>
            <SharedList items={nearbyCategories} />
            <SharedList items={nearbyActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {occupancyAnalysis.available ? (
          <ReportSection title="Occupation">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(occupancyAnalysis.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Impact décision"
                value={stringOrNumberValue(
                  occupancyAnalysis.decisionImpact,
                  `À vérifier ${wording.beforeBid}`,
                )}
              />
            </div>
            <SharedList items={occupancyEvidence} limit={4} />
            <SharedList items={occupancyActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {auctionCostAnalysis.available ? (
          <ReportSection title="Frais et garantie">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Niveau de confiance"
                value={stringOrNumberValue(auctionCostAnalysis.confidenceLabel, "À confirmer")}
              />
              <SharedMetric
                label="Garantie"
                value={reportGuaranteeText(reportGuarantee(sale, consignation)) ?? "À confirmer"}
              />
              <SharedMetric
                label="Émoluments TTC"
                value={formatKnownPrice(numberValue(auctionCostAnalysis.emolumentsTtcEur))}
              />
              <SharedMetric
                label="Droits estimés"
                value={formatKnownPrice(numberValue(auctionCostAnalysis.registrationDutiesEur))}
              />
            </div>
            <SharedList items={auctionCostSignals} limit={4} />
            <SharedList items={auctionCostActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {legalAttentionAnalysis.available ? (
          <ReportSection title="Points à vérifier dans les pièces">
            <div className="grid gap-x-10 border-b border-rule sm:grid-cols-2">
              <SharedMetric
                label="Synthèse"
                value={stringOrNumberValue(legalAttentionAnalysis.summary, "Points à relire")}
              />
              <SharedMetric
                label="Niveau de revue"
                value={stringOrNumberValue(legalAttentionAnalysis.confidenceLabel, "À vérifier")}
              />
            </div>
            <SharedList items={legalAttentionItems} limit={6} />
            <SharedList items={legalAttentionActions} limit={4} muted />
            <p className="mt-5 text-sm leading-relaxed text-ink-soft">
              {stringOrNumberValue(
                legalAttentionAnalysis.disclaimer,
                "Revue opérationnelle, sans avis juridique.",
              )}
            </p>
          </ReportSection>
        ) : null}

        {legalAttentionPoints.length ? (
          <ReportSection title="Points d'attention">
            <ul className={LIST}>
              {legalAttentionPoints.map((point, index) => (
                <li key={`${index}-${String(point)}`}>{stringOrNumberValue(point, "")}</li>
              ))}
            </ul>
          </ReportSection>
        ) : null}

        {sourceTrace.length ? (
          <ReportSection title="Sources et traçabilité">
            <ul className="divide-y divide-rule border-y border-rule">
              {sourceTrace.map((entry) => (
                <li key={entry.id} className="py-4 leading-relaxed">
                  <p className="font-semibold">{entry.label}</p>
                  <p className="text-ink-soft">
                    {entry.sourceName}
                    {entry.capturedAt ? ` · ${formatDate(entry.capturedAt)}` : ""}
                  </p>
                  {entry.detail ? <p className="mt-1">{entry.detail}</p> : null}
                  <p className="mt-1 text-sm text-ink-soft">{entry.confidenceLabel}</p>
                  {entry.url ? (
                    <a
                      className="text-action"
                      href={entry.url}
                      rel="noreferrer"
                      target={entry.url.startsWith("http") ? "_blank" : undefined}
                    >
                      Ouvrir la source
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          </ReportSection>
        ) : null}

        {limitations.length ? (
          <ReportSection title="Limites à confirmer">
            <ul className={LIST}>
              {limitations.map((limitation, index) => (
                <li key={`${index}-${limitation}`}>{limitation}</li>
              ))}
            </ul>
          </ReportSection>
        ) : null}

        <Notice tone="info" className="mt-2">
          {/* L'avertissement enregistré dit « avant toute enchère » : pour une vente par offres, « avant
              toute offre ». */}
          {typeof report.disclaimer === "string"
            ? report.disclaimer.replaceAll("avant toute enchère", wording.beforeAnyBid)
            : report.disclaimer}
        </Notice>
        <p className="mt-10 leading-relaxed">
          Cette analyse a été préparée avec Immojudis.{" "}
          <Link href="/annonce-exemple" className="text-action">
            Voir une analyse exemple
          </Link>
        </p>
        <SharedReportSignup state="open" />
      </article>
    </PageShell>
  );
}

const LIST = "mt-6 divide-y divide-rule border-y border-rule leading-relaxed [&>li]:py-2.5";

/** Un chapitre du rapport : son titre à gauche, ses faits et ses listes à droite. */
function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-16 gap-y-6 border-b border-rule py-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.7fr)]">
      <h2 className="title-row text-[clamp(28px,2.7vw,42px)] leading-[1.05]">{title}</h2>
      <div className="min-w-0 wrap-anywhere">{children}</div>
    </section>
  );
}

function SharedMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-t border-rule py-3.5">
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="mt-0.5 font-semibold">{value || "À confirmer"}</p>
    </div>
  );
}

function SharedList({
  items,
  limit,
  muted = false,
}: {
  items: string[];
  limit?: number;
  muted?: boolean;
}) {
  if (!items.length) return null;
  return (
    <ul className={cn(LIST, muted && "text-ink-soft")}>
      {(limit == null ? items : items.slice(0, limit)).map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}

function SharedExternalLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="text-action" href={href} rel="noreferrer" target="_blank">
      {label}
    </a>
  );
}

/** Ce que le rapport n'a pas pu calculer : ni zéro, ni « prix non communiqué ». */
const NOT_COMPUTED = "Non calculé";

function formatComputedPrice(value: unknown, missing = NOT_COMPUTED): string {
  const amount = numberValue(value);
  return amount == null ? missing : formatPrice(amount);
}

function formatComputedPercent(value: unknown): string {
  return numberValue(value) == null ? NOT_COMPUTED : formatReportPercent(value);
}

function formatKnownCount(value: unknown, suffix: string, missing: string): string {
  const count = stringOrNumberValue(value, "");
  return count ? `${count}${suffix}` : missing;
}

function formatKnownPrice(value: number | null): string {
  return value == null ? "À confirmer" : formatPrice(value);
}

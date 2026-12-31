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
import { buttonClasses } from "@/components/ui/primitives";
import {
  formatCompactAddress,
  formatDate,
  formatNumber,
  formatPrice,
  formatPricePerM2,
  formatStartingPrice,
} from "@/lib/format";
import { reportSaleSchedule } from "@/lib/report-sale-schedule";
import { describeReportSimulation } from "@/lib/report-simulation";
import { asRecord, numberValue, stringOrNumberValue, stringValue } from "@/lib/guards";
import { cn } from "@/lib/utils";
import { counted } from "@/lib/format/counted";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { LOCKED_ANALYSIS_LABEL } from "@/lib/property-report/entitlements";
import { acquisitionCostBasis } from "@/lib/property-report/ceiling-notes";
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
        title="Ce rapport n’est plus partagé"
        description={UNAVAILABLE_REASON_TEXT[report.reason]}
      >
        <p className="mt-3 text-lg leading-relaxed text-pretty">
          Immojudis aide à préparer l’achat d’un bien vendu aux enchères. Vous pouvez voir à quoi
          ressemble une analyse sur un exemple fictif.
        </p>
        <Link href="/annonce-exemple" className={buttonClasses({ size: "lg", className: "mt-6" })}>
          Voir une fiche exemple
        </Link>
        <SharedReportSignup state="unavailable" />
      </StatusPage>
    );
  }
  if (report instanceof ReportSourceChangedError) {
    return (
      <StatusPage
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
  const valuationRiskFlags = normalizeValuationRiskFlags(valuationAudit);
  const valuationLimitations = normalizeStringList(valuationAudit.limitations);
  const opportunity = asRecord(analysis.opportunity);
  // Vente refusée (droit partiel) : ni prix ni échantillon à attendre, la raison à leur place.
  const refused =
    typeof opportunity.marketRefusal === "string"
      ? unreliableEstimateNotes(opportunity.marketRefusal).gap
      : null;
  const rentabilityScore = asRecord(opportunity.rentabilityScore);
  const acquisitionCosts = asRecord(opportunity.acquisitionCosts);
  const apparentDiscountPct = numberValue(opportunity.apparentDiscountPct);
  const marketGap =
    apparentDiscountPct != null
      ? formatReportMarketGap(apparentDiscountPct)
      : textOrNull(opportunity.apparentDiscountNote);
  const medianPricePerM2 = valueEstimate.medianPricePerM2
    ? formatPricePerM2(numberValue(valueEstimate.medianPricePerM2))
    : refused;
  const aggregateMedianNote = textOrNull(valueEstimate.aggregateMedianNote);
  const sample =
    refused || aggregateMedianNote
      ? null
      : formatReportQuantity(valueEstimate.sampleSize, "vente comparable", "");
  const estimateQuality =
    textOrNull(marketComparables.confidenceLabel) ?? textOrNull(valueEstimate.qualityLabel);
  const hasMarketFacts = Boolean(marketGap || medianPricePerM2 || aggregateMedianNote || sample);
  const totalCost = priceOrNull(acquisitionCosts.totalCost);
  const unknownFeesReason = textOrNull(acquisitionCosts.unknownFeesReason);
  const estimatedFees = unknownFeesReason
    ? `Non calculés (${unknownFeesReason})`
    : priceOrNull(acquisitionCosts.acquisitionFeesTotal);
  const grossYield = percentOrNull(opportunity.grossYieldPct);
  const netYield = percentOrNull(rentabilityScore.netYieldPct);
  const monthlyCashflow = priceOrNull(rentabilityScore.cashflowMonthly);
  const rentabilityReason = textOrNull(rentabilityScore.reason);
  const rentabilityUnavailable =
    numberValue(rentabilityScore.score) == null && rentabilityReason
      ? `Non calculée (${rentabilityReason})`
      : null;
  const hasYieldFacts = Boolean(
    estimatedFees ||
    totalCost ||
    grossYield ||
    netYield ||
    monthlyCashflow ||
    rentabilityUnavailable,
  );
  const presumedSurfaceNote = reportPresumedSurfaceNote(sale);
  const rentReference = reportRentReference(opportunity.rentReference);
  const legalAttentionPoints = normalizeStringList(analysis.legalAttentionPoints);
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
  const visitCount = normalizeStringList(audienceReadinessAnalysis.visitDates).length;
  const audienceReadinessActions = normalizeStringList(audienceReadinessAnalysis.nextActions);
  const ceiling = asRecord(report.ceiling);
  const personalSimulation = describeReportSimulation(ceiling.personalSimulation);
  // Vocabulaire du régime du plafond : « mise à prix » et « enchère », ou « première offre possible »
  // et « offre » pour une vente notariale interactive.
  const wording = reportWording(ceiling.regime, sale.venueType);
  const costBasis = acquisitionCostBasis(ceiling);
  const worksNote = textOrNull(ceiling.worksNote);
  const estimatedFeeLabels = Array.isArray(ceiling.estimatedFees)
    ? ceiling.estimatedFees.filter((fee): fee is string => typeof fee === "string")
    : [];

  return (
    <PageShell
      title={report.title}
      // Le destinataire du lien n'a pas accepté les CGU : l'avertissement vient avant les chiffres.
      description={<p>{reportIndicativeNotice(report.generatedAt)}</p>}
      meta={[
        "Rapport partagé Immojudis",
        report.generatedAt ? null : `mis à jour le ${formatDate(report.updatedAt)}`,
        report.sharedAt ? `partagé le ${formatDate(report.sharedAt)}` : null,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <article>
        {/* Ce que le destinataire vient chercher : quel bien, quand, à partir de combien, jusqu'où. */}
        <section className={FACTS} aria-label="L’essentiel">
          <SharedMetric
            label="Localisation"
            value={formatCompactAddress(
              [sale.address, sale.city, sale.department].map(stringValue),
            )}
          />
          {reportSaleSchedule(sale).map(({ label, value }) => (
            <SharedMetric key={label} label={label} value={value} />
          ))}
          <SharedMetric
            label={wording.referencePrice}
            value={formatStartingPrice(numberValue(sale.startingPrice))}
          />
          <SharedMetric
            label={stringOrNumberValue(ceiling.label, wording.ceilingLabel)}
            value={
              ceiling.available
                ? formatPrice(numberValue(ceiling.maxBid))
                : stringOrNumberValue(ceiling.reason, "Plafond indisponible")
            }
          />
        </section>

        {ceiling.available === true &&
        (worksNote ||
          ceiling.reserveNotice ||
          ceiling.scopeNote ||
          estimatedFeeLabels.length > 0) ? (
          <section
            className="border-b border-rule py-6 leading-relaxed"
            aria-label="Réserves sur le plafond"
          >
            {worksNote ? <p className="mb-2 text-ink-soft last:mb-0">{worksNote}</p> : null}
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

        <section className={FACTS} aria-label="Le bien">
          {/* Valeur estimée, écart et rendement calculés sur une surface présumée : dit avant les chiffres. */}
          {presumedSurfaceNote ? (
            <p className="py-4 leading-relaxed text-ink-soft sm:col-span-2 lg:col-span-4">
              {presumedSurfaceNote}
            </p>
          ) : null}
          <SharedMetric
            label="Valeur médiane estimée"
            value={
              priceOrNull(opportunity.estimatedMarketValue) ??
              textOrNull(opportunity.estimatedMarketValueNote)
            }
          />
          <SharedMetric
            label="Occupation"
            // Une inconnue qui change la décision se dit ; les autres faits sans donnée sont omis.
            value={
              textOrNull(occupancyAnalysis.summary) ?? textOrNull(sale.occupancy) ?? NOT_PROVIDED
            }
          />
          <SharedMetric label="Surface" value={reportSurfaceLabel(sale) ?? NOT_PROVIDED} />
          <SharedMetric label="Type" value={textOrNull(sale.propertyType)} />
          <SharedMetric label={wording.venueLabel} value={textOrNull(sale.tribunal)} />
          <SharedMetric
            label="Documents"
            value={formatReportQuantity(analysis.documentsCount, "pièce", "")}
          />
        </section>

        {personalSimulation ? (
          <ReportSection title="Scénario personnel sauvegardé">
            <SharedMetrics>
              {personalSimulation.map(([label, value]) => (
                <SharedMetric key={label} label={label} value={value} />
              ))}
              <SharedMetric
                label="Marge de sécurité"
                value={formatReportPercent(ceiling.safetyDiscountPct)}
              />
              <SharedMetric label="Base retenue" value={textOrNull(ceiling.basisLabel)} />
              <SharedMetric label={`Coût complet ${costBasis}`} value={totalCost} />
            </SharedMetrics>
          </ReportSection>
        ) : null}

        {hasMarketFacts ? (
          <ReportSection title="Prix de marché">
            <SharedMetrics>
              {/* Comme le PDF : sans pourcentage, la phrase qui dit pourquoi (estimation non fiable, bien
                  occupé, écart non significatif). */}
              <SharedMetric label={wording.marketGapLabel} value={marketGap} />
              <SharedMetric label="Prix/m² médian" value={medianPricePerM2} />
              {/* Repli sur la médiane DVF agrégée : la médiane, son échelle et ses ventes, sans échantillon
                  de ventes comparables (n° 50). */}
              <SharedMetric label="Médiane DVF agrégée" value={aggregateMedianNote} />
              <SharedMetric label="Échantillon DVF" value={sample} />
              <SharedMetric label="Qualité de l’échantillon de ventes" value={estimateQuality} />
            </SharedMetrics>
          </ReportSection>
        ) : null}

        {hasYieldFacts ? (
          <ReportSection title="Coût et rendement">
            <SharedMetrics>
              <SharedMetric label={`Frais estimés, ${costBasis}`} value={estimatedFees} />
              {/* Avec un scénario personnel, le coût complet est déjà donné avec lui. */}
              <SharedMetric
                label={`Coût complet ${costBasis}`}
                value={personalSimulation ? null : totalCost}
              />
              <SharedMetric
                label={
                  rentReference
                    ? "Rendement brut potentiel, charges comprises"
                    : "Rendement brut potentiel"
                }
                value={grossYield}
              />
              <SharedMetric
                label={
                  rentReference ? "Rendement estimé, charges comprises" : "Rendement net estimé"
                }
                value={netYield}
              />
              <SharedMetric label="Cashflow mensuel" value={monthlyCashflow} />
              <SharedMetric label="Rentabilité" value={rentabilityUnavailable} />
            </SharedMetrics>
            {rentReference ? (
              <RentSourceNotice reference={rentReference} className="pt-4 text-sm text-ink-soft" />
            ) : null}
          </ReportSection>
        ) : null}

        {marketComparables.available ? (
          <ReportSection title="Comparables DVF">
            <SharedSummary text={marketComparables.summary} />
            <SharedMetrics>
              <SharedMetric
                label="Fourchette"
                value={textOrNull(marketComparables.priceRangeLabel)}
              />
            </SharedMetrics>
            <SharedList items={retainedComparables} limit={5} />
            {addressHistory.length ? (
              <div className="mt-7">
                <h3 className="font-sans font-semibold">Ventes passées à cette adresse</h3>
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
          <ReportSection title="Contrôle de l’estimation">
            <SharedSummary text={valuationAudit.confidenceLabel} />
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
            <SharedSummary text={activeComparablesAnalysis.summary} />
            <SharedConfidence value={activeComparablesAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Périmètre"
                value={textOrNull(activeComparablesAnalysis.scopeLabel)}
              />
            </SharedMetrics>
            <SharedList items={activeComparableItems} limit={5} />
            <SharedList items={activeComparableActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {audienceReadinessAnalysis.available ? (
          <ReportSection title={wording.audiencePreparation}>
            <SharedSummary text={audienceReadinessAnalysis.summary} />
            <SharedMetrics>
              <SharedMetric
                label="Urgence"
                value={textOrNull(audienceReadinessAnalysis.urgencyLabel)}
              />
              <SharedMetric
                label="Visites"
                value={visitCount ? counted(visitCount, "mention") : null}
              />
            </SharedMetrics>
            <SharedList items={audienceChecklistItems} />
            <SharedList items={audienceReadinessActions} limit={4} muted />
          </ReportSection>
        ) : null}

        {cadastral.available ? (
          <ReportSection title="Analyse cadastrale">
            <SharedSummary text={cadastral.summary} />
            <SharedConfidence value={cadastral.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Surface terrain"
                value={landSurfaceM2 == null ? null : `${formatNumber(landSurfaceM2)} m²`}
              />
            </SharedMetrics>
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
            <SharedSummary text={dpe.label} />
            <SharedConfidence value={dpe.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric label="Impact" value={textOrNull(dpe.impactLabel)} />
              <SharedMetric
                label="Priorité travaux"
                value={renovationPriorityLabel(dpe.renovationPriority)}
              />
              <SharedMetric label="Source" value={dpeSourceLabel(dpe.source)} />
            </SharedMetrics>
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
            <SharedSummary text={renovationAnalysis.summary} />
            <SharedConfidence value={renovationAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Priorité"
                value={renovationPriorityLabel(renovationAnalysis.priority)}
              />
              <SharedMetric label="Budget indicatif" value={renovationBudgetRange} />
            </SharedMetrics>
            <SharedList items={renovationEvidence} limit={4} />
            <SharedList items={renovationActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {urbanPlanningAnalysis.status || urbanPlanningMissingChecks.length ? (
          <ReportSection title="Urbanisme, permis et servitudes">
            <SharedSummary text={urbanPlanningAnalysis.summary} />
            <SharedConfidence value={urbanPlanningAnalysis.confidenceLabel} />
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
            <SharedSummary text={streetFacadeAnalysis.summary} />
            <SharedConfidence value={streetFacadeAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric label="Adresse" value={textOrNull(streetFacadeAnalysis.addressLabel)} />
            </SharedMetrics>
            {mapUrl || streetLevelUrl || aerial3dUrl ? (
              <div className="mt-4 flex flex-wrap gap-x-7">
                {streetLevelUrl ? (
                  <SharedExternalLink href={streetLevelUrl} label="Vue de la rue" />
                ) : null}
                {aerial3dUrl ? (
                  <SharedExternalLink href={aerial3dUrl} label="Vue aérienne" />
                ) : null}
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
            <SharedSummary text={neighborhoodAnalysis.summary} />
            <SharedConfidence value={neighborhoodAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Marché local"
                value={textOrNull(neighborhoodAnalysis.marketPositionLabel)}
              />
              <SharedMetric
                label="Services"
                value={textOrNull(neighborhoodAnalysis.serviceCoverageLabel)}
              />
              <SharedMetric
                label="Localisation"
                value={textOrNull(neighborhoodAnalysis.locationQualityLabel)}
              />
            </SharedMetrics>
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
            <SharedSummary text={demographicAnalysis.summary} />
            <SharedConfidence value={demographicAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Profil local"
                value={textOrNull(demographicAnalysis.profileLabel)}
              />
              <SharedMetric label="Demande" value={textOrNull(demographicAnalysis.demandLabel)} />
            </SharedMetrics>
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
            <SharedSummary text={nearbyServices.summary} />
            <SharedConfidence value={nearbyServices.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Localisation"
                value={locationQualityLabel(nearbyServices.locationQuality)}
              />
            </SharedMetrics>
            <SharedList items={nearbyCategories} />
            <SharedList items={nearbyActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {occupancyAnalysis.available &&
        (occupancyAnalysis.confidenceLabel ||
          occupancyEvidence.length ||
          occupancyActions.length) ? (
          <ReportSection title="Occupation">
            <SharedConfidence value={occupancyAnalysis.confidenceLabel} />
            <SharedList items={occupancyEvidence} limit={4} />
            <SharedList items={occupancyActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {auctionCostAnalysis.available ? (
          <ReportSection title="Frais et garantie">
            <SharedSummary text={auctionCostAnalysis.summary} />
            <SharedConfidence value={auctionCostAnalysis.confidenceLabel} />
            <SharedMetrics>
              <SharedMetric
                label="Garantie"
                value={reportGuaranteeText(reportGuarantee(sale, consignation))}
              />
              <SharedMetric
                label="Émoluments TTC"
                value={priceOrNull(auctionCostAnalysis.emolumentsTtcEur)}
              />
              <SharedMetric
                label="Droits estimés"
                value={priceOrNull(auctionCostAnalysis.registrationDutiesEur)}
              />
            </SharedMetrics>
            <SharedList items={auctionCostSignals} limit={4} />
            <SharedList items={auctionCostActions} limit={3} muted />
          </ReportSection>
        ) : null}

        {legalAttentionAnalysis.available || legalAttentionPoints.length ? (
          <ReportSection title="À vérifier">
            <SharedSummary text={legalAttentionAnalysis.summary} />
            <SharedConfidence
              label="Niveau de revue"
              value={legalAttentionAnalysis.confidenceLabel}
            />
            {/* Un rapport ancien n'a que les points, sans leur détail. */}
            {legalAttentionItems.length ? (
              <SharedList items={legalAttentionItems} />
            ) : (
              <SharedList items={legalAttentionPoints} />
            )}
            <SharedList items={legalAttentionActions} limit={4} muted />
            {legalAttentionAnalysis.available ? (
              <p className="mt-5 text-sm leading-relaxed text-ink-soft">
                {stringOrNumberValue(
                  legalAttentionAnalysis.disclaimer,
                  "Revue opérationnelle, sans avis juridique.",
                )}
              </p>
            ) : null}
          </ReportSection>
        ) : null}

        {sourceTrace.length || limitations.length ? (
          <ReportSection title="Sources et limites">
            {sourceTrace.length ? (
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
            ) : null}
            <SharedList items={limitations} muted />
          </ReportSection>
        ) : null}

        <SharedReportSignup state="open" />
      </article>
    </PageShell>
  );
}

const NOT_PROVIDED = "Non renseignée";

const FACTS =
  "grid gap-x-10 border-b border-rule pb-8 sm:grid-cols-2 lg:grid-cols-4 [&:not(:first-of-type)]:pt-8";

const LIST = "mt-6 divide-y divide-rule border-y border-rule leading-relaxed [&>li]:py-2.5";

/** Un chapitre du rapport : son titre à gauche, ses faits et ses listes à droite. */
function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-16 gap-y-6 border-b border-rule py-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.7fr)]">
      <h2 className="title-item">{title}</h2>
      <div className="min-w-0 wrap-anywhere">{children}</div>
    </section>
  );
}

function SharedMetrics({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-x-10 border-b border-rule empty:hidden sm:grid-cols-2">{children}</div>
  );
}

/** Un fait du rapport. Sans donnée, rien : le destinataire n'a pas à lire ce qui manque à l'analyse. */
function SharedMetric({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="border-t border-rule py-3.5">
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="mt-0.5 font-semibold">{value}</p>
    </div>
  );
}

function SharedSummary({ text }: { text: unknown }) {
  const summary = textOrNull(text);
  return summary ? <p className="mb-6 leading-relaxed">{summary}</p> : null;
}

/** La confiance d'une analyse, sous sa phrase ; sans valeur enregistrée ou analyse verrouillée, rien. */
function SharedConfidence({ label = "Confiance", value }: { label?: string; value: unknown }) {
  const confidence = textOrNull(value);
  return confidence && confidence !== LOCKED_ANALYSIS_LABEL ? (
    <p className="mb-6 text-sm text-ink-soft [p+&]:-mt-4">
      {label} : {confidence}
    </p>
  ) : null;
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

function textOrNull(value: unknown): string | null {
  return stringOrNumberValue(value, "") || null;
}

function priceOrNull(value: unknown): string | null {
  const amount = numberValue(value);
  return amount == null ? null : formatPrice(amount);
}

function percentOrNull(value: unknown): string | null {
  return numberValue(value) == null ? null : formatReportPercent(value);
}

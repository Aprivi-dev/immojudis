"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { WorksScenarioSelector } from "@/components/bid-ceiling/BidCeilingWorks";
import {
  useDocumentReading,
  type ReadingQueryArgs,
} from "@/components/sale-detail/DocumentReadingSection";
import { WorksBreakdownPanel } from "@/components/sale-detail/WorksBreakdownPanel";
import type { CeilingWorksKey } from "@/lib/bid-ceiling-engine";
import { openFindings } from "@/lib/document-findings";
import { readingHighlights, unreadablePiecesSentence } from "@/lib/document-reading";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import { formatPrice } from "@/lib/format";
import { WORKS_SCENARIOS, type WorksScenarioKey } from "@/lib/profitability";
import * as queryKeys from "@/lib/query-keys";
import { riskEvidence } from "@/lib/risk-evidence";
import { fetchSaleDpe, saleDpeDisplay, type SaleDpeDisplay } from "@/lib/sale-public-dpe";
import type { WorksBreakdownItem } from "@/lib/works-breakdown";
import { dpeRentalNote, saleCondition, suggestWorksScenario } from "@/lib/works-guidance";
import type { AuctionSale, SaleRisk } from "@/lib/types";
import styles from "./ListingWorks.module.css";

function workRisks(sale: AuctionSale): SaleRisk[] {
  return (sale.risks ?? []).filter((risk) =>
    /work|travaux|rénov|renov/i.test(`${risk.risk_type} ${risk.risk_label}`),
  );
}

/**
 * Ce que la lecture des pièces dit de l'état du bien, quand le dossier ne relève aucun point de
 * travaux : le constat sur les désordres s'il y en a un, sinon les points du thème. `count` : le nombre de points, `null` tant que les pièces ne sont pas lues.
 */
function useWorksReading(sale: AuctionSale, args: ReadingQueryArgs) {
  const { data, isLoading, isError } = useDocumentReading(args);
  if (isLoading) return { count: null, note: "Lecture des pièces en cours…" };
  if (isError) return { count: null, note: "La lecture des pièces n’a pas pu être chargée." };
  const citations = (
    <a href="#pieces" className="underline underline-offset-2">
      Voir les citations
    </a>
  );
  const finding =
    data?.access === "full" &&
    openFindings(data.findings ?? []).find(({ subject }) => subject === "desordres");
  if (finding)
    return {
      count: finding.state === "present" ? 1 : null,
      note: (
        <>
          {finding.title}. {citations}.
        </>
      ),
    };
  const textRecovered = sale.documents_rich?.some((document) => (document.text_chars ?? 0) > 0);
  if (data?.access !== "full" || (data.status !== "completed" && !textRecovered))
    return { count: null, note: "Aucune pièce lue." };
  if (data.status !== "completed")
    return {
      count: null,
      note: unreadablePiecesSentence(data.status) ?? "Lecture des pièces en préparation.",
    };
  const points = data.points.filter((point) => point.theme === "etat_travaux");
  const [first] = readingHighlights(points, 1);
  if (!first)
    return { count: 0, note: "Aucun point sur l’état ou les travaux relevé dans les pièces lues." };
  const others = points.length - 1;
  return {
    count: points.length,
    note: (
      <>
        Relevé dans les pièces : {first.title} ({first.document?.label ?? "Pièce du dossier"}, page{" "}
        {first.page})
        {others > 0
          ? `, et ${others} autre${others > 1 ? "s" : ""} point${others > 1 ? "s" : ""}`
          : ""}
        . {citations}.
      </>
    ),
  };
}

/** Le DPE de la vente, avec ce que donnent les pièces et la base de l'ADEME pour les comptes qui voient déjà ce bloc. */
function useSaleDpe(sale: AuctionSale, args: ReadingQueryArgs): SaleDpeDisplay {
  const reading = useDocumentReading(args);
  const { data: facts } = useQuery({
    queryKey: queryKeys.salePublicDpe(args.saleId, args.access, args.userKey),
    queryFn: () => fetchSaleDpe(args.saleId),
    enabled: args.enabled && args.access !== "discovery",
    staleTime: 10 * 60_000,
    retry: false,
  });
  // La classe des pièces réunit deux sources : aucune n'est dite avant que la lecture ait répondu.
  const settledFacts = reading.isLoading ? null : (facts ?? null);
  const full = reading.data?.access === "full" ? reading.data : null;
  return useMemo(() => saleDpeDisplay(sale, settledFacts, full), [sale, settledFacts, full]);
}

type ListingWorksProps = {
  sale: AuctionSale;
  /** La lecture des pièces de la vente, telle que ce compte peut la lire. */
  reading: ReadingQueryArgs;
  estimatedBudget: number | null;
  /** Ce qui fixe ce budget : un scénario au m², ou un montant chiffré par l'utilisateur. */
  worksKey?: CeilingWorksKey;
  /** Built surface used by the scenario budgets; the scenario picker needs it. */
  surface?: number | null;
  /** Retains a scenario (`null` for « Aucun travaux »). */
  onScenarioSelect?: (scenario: WorksScenarioKey | null) => void;
  /** Works envelope still compatible with the ceiling at the simulated bid. */
  maxWorks?: number | null;
  /** Postes saisis dans « Détail de vos travaux » (conservés avec les hypothèses du calcul). */
  worksBreakdown?: readonly WorksBreakdownItem[];
  /** Reçoit les postes ; sans lui, le panneau « Détailler les travaux » est absent. */
  onWorksBreakdownChange?: (items: WorksBreakdownItem[]) => void;
  /** Budget que le total de ces postes a remplacé. */
  replacedWorksKey?: CeilingWorksKey;
};

function normalizeBudget(value: number | null): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

export function ListingWorks({
  sale,
  reading,
  estimatedBudget,
  worksKey,
  surface = null,
  onScenarioSelect,
  maxWorks = null,
  worksBreakdown = [],
  onWorksBreakdownChange,
  replacedWorksKey,
}: ListingWorksProps) {
  const normalizedEstimatedBudget = normalizeBudget(estimatedBudget);
  const risks = workRisks(sale);
  const firstRisk = risks[0];
  const worksReading = useWorksReading(sale, reading);
  const findingCount = risks.length || worksReading.count;
  const scenarioSurface = surface != null && surface > 0 ? surface : null;
  const selectedScenarioConfig = WORKS_SCENARIOS.find((item) => item.key === worksKey);
  // Un scénario repris après le détail n'est plus remplacé.
  const replacedScenario =
    worksKey === "devis"
      ? WORKS_SCENARIOS.find((item) => item.key === replacedWorksKey)?.label
      : undefined;
  const showScenarioPicker = scenarioSurface != null && onScenarioSelect != null;
  const condition = useMemo(() => saleCondition(sale), [sale]);
  const dpeClass = useMemo(() => buildDpeAnalysis(sale).class, [sale]);
  const dpe = useSaleDpe(sale, reading);
  const acceptedEnergy = sale.accepted_reply_facts?.energy;
  const suggestion = suggestWorksScenario(condition, dpeClass);
  const dpeNote = dpeRentalNote(dpe.saleClass);
  const budgetLabel =
    normalizedEstimatedBudget == null
      ? "Données insuffisantes"
      : normalizedEstimatedBudget === 0
        ? "Aucun travaux"
        : selectedScenarioConfig
          ? selectedScenarioConfig.label
          : "Montant personnalisé";
  const budgetNote =
    normalizedEstimatedBudget == null
      ? "Aucune enveloppe disponible dans cette fiche. Ajoutez des postes vérifiés pour créer votre hypothèse."
      : normalizedEstimatedBudget === 0
        ? showScenarioPicker
          ? "Aucun budget retenu : choisissez un scénario ci-dessus ou détaillez vos postes."
          : "Aucun budget retenu dans cette simulation."
        : selectedScenarioConfig && scenarioSurface
          ? `Estimation : ${new Intl.NumberFormat("fr-FR").format(scenarioSurface)} m² × ${formatPrice(selectedScenarioConfig.pricePerM2)}/m², à confirmer lors de la visite.`
          : "Enveloppe de simulation à confirmer lors de la visite.";
  const exceedsEnvelope =
    maxWorks != null &&
    normalizedEstimatedBudget != null &&
    normalizedEstimatedBudget > Math.max(0, maxWorks);

  return (
    <section aria-label="Travaux et état du bien" className={styles.section}>
      <p className={styles.subtitle}>
        Chiffrez votre projet et faites confirmer les postes lors de la visite.
      </p>

      {showScenarioPicker ? (
        <div className="mt-10">
          <WorksScenarioSelector
            surface={scenarioSurface}
            works={normalizedEstimatedBudget ?? 0}
            selectedScenario={selectedScenarioConfig?.key ?? null}
            suggestedScenario={suggestion ? suggestion.scenario : undefined}
            suggestionReason={suggestion?.reason}
            onSelect={onScenarioSelect}
          />
        </div>
      ) : null}

      <div className={styles.results}>
        <article>
          <div className={styles.resultTopline}>
            <p className="font-semibold">Budget travaux retenu</p>
            <span className={styles.badge}>{budgetLabel}</span>
          </div>
          <p className={`figure ${styles.resultValue}`} aria-live="polite">
            {normalizedEstimatedBudget != null
              ? formatPrice(normalizedEstimatedBudget)
              : "Non estimé"}
          </p>
          <p className={styles.note}>{budgetNote}</p>
          {exceedsEnvelope ? (
            <p className={styles.envelopeWarning}>
              Ce budget dépasse l’enveloppe travaux maximale (
              {formatPrice(Math.max(0, Math.floor((maxWorks ?? 0) / 100) * 100))}) : même à la mise
              simulée, le coût complet dépasserait le seuil de marché. L’enchère plafond baisse
              d’autant.
            </p>
          ) : null}
        </article>

        <article>
          <div className={styles.resultTopline}>
            <p className="font-semibold">État et énergie</p>
            {findingCount == null ? null : (
              <span className={styles.badge}>
                {findingCount === 0
                  ? "Aucun constat"
                  : `${findingCount} constat${findingCount > 1 ? "s" : ""}`}
              </span>
            )}
          </div>
          <dl className={styles.facts}>
            <div>
              <dt>État du bien</dt>
              <dd>{condition ?? "Non décrit dans le dossier"}</dd>
            </div>
            <div>
              <dt>Diagnostic énergétique</dt>
              <dd>
                {dpe.label ?? (acceptedEnergy ? null : "Classe DPE non identifiée")}
                {acceptedEnergy ? <p>{acceptedEnergy}</p> : null}
                {dpe.publicData ? (
                  <div className={styles.publicData}>
                    <p>{dpe.publicData.origin}</p>
                    <p>{dpe.publicData.caution}</p>
                  </div>
                ) : null}
                {dpe.gap ? <p className={styles.publicData}>{dpe.gap}</p> : null}
              </dd>
            </div>
            {dpe.publicData?.surface ? (
              <div>
                <dt>Surface indiquée par ce diagnostic</dt>
                <dd>
                  {dpe.publicData.surface}
                  <p className={styles.publicData}>
                    Donnée publique (ADEME), non vérifiée par la vente. Elle ne sert à aucun calcul.
                  </p>
                </dd>
              </div>
            ) : null}
          </dl>
          {dpeNote ? (
            <p className={styles.dpeNote} data-tone={dpeNote.tone}>
              {dpeNote.text}
            </p>
          ) : null}
          <p className={styles.note}>
            {firstRisk
              ? `${firstRisk.risk_label}${risks.length > 1 ? ` et ${risks.length - 1} autre${risks.length > 2 ? "s" : ""} point${risks.length > 2 ? "s" : ""}` : ""} : voir les constats ci-dessous.`
              : worksReading.note}
          </p>
        </article>
      </div>

      {onWorksBreakdownChange ? (
        <WorksBreakdownPanel
          items={worksBreakdown}
          onChange={onWorksBreakdownChange}
          replacedScenario={replacedScenario}
        />
      ) : null}

      {risks.length > 0 ? (
        <details className="border-b border-rule">
          <summary className="ruled-link">
            <span className="flex flex-wrap items-baseline gap-x-4">
              Voir les constats et les sources
              <span className="font-normal text-ink-soft">
                {risks.length} point{risks.length > 1 ? "s" : ""}
              </span>
            </span>
          </summary>

          <div className="pb-6">
            <ul className={styles.evidenceList} aria-label="Points travaux du dossier">
              {risks.map((risk, index) => {
                const evidence = riskEvidence(risk);
                const proof = evidence.proofs[0];
                return (
                  <li key={`${risk.risk_type}-${risk.risk_label}-${index}`}>
                    <p className="text-lg font-semibold">{risk.risk_label}</p>
                    <div className={styles.evidenceText}>
                      {proof.excerpt ? <p>{proof.excerpt}</p> : null}
                      <p>
                        {proof.url ? (
                          <a href={proof.url} target="_blank" rel="noopener noreferrer">
                            {proof.label} (nouvel onglet)
                          </a>
                        ) : (
                          proof.label
                        )}
                        {proof.page != null ? ` · page ${proof.page}` : ""}
                      </p>
                      <p>{evidence.action}</p>
                    </div>
                  </li>
                );
              })}
            </ul>

            {normalizedEstimatedBudget != null ? (
              <p className={`${styles.note} pt-2`}>
                Cette enveloppe est une hypothèse ajustable dans le calcul d’enchère plafond ; elle
                reste à confirmer après la visite du bien.
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}

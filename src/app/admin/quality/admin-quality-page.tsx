"use client";

import Link from "next/link";
import { formatPercent, formatShareAsPercent } from "@/lib/format/numbers";
import { saleDetailPath } from "@/lib/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  AdminCatalogueQualityPanel,
  CATALOGUE_QUALITY_QUERY_KEY,
} from "@/components/admin/AdminCatalogueQualityPanel";
import { AdminPepitesPanel, PEPITES_QUERY_KEY } from "@/components/admin/AdminPepitesPanel";
import { AdminSaleFeedbackPanel } from "@/components/admin/AdminSaleFeedbackPanel";
import { AdminPanel, AdminSectionHeading, AdminShell } from "@/components/admin/AdminShell";
import { AdminTabPanel, AdminTabs } from "@/components/admin/AdminTabs";
import { useAdminTabParam } from "@/components/admin/use-admin-tab-param";
import { AdminPill } from "@/components/admin/admin-pill";
import { AdminQueryErrorNotice, useAdminRefresh } from "@/components/admin/admin-ui";
import { saleDisplayTitle } from "@/lib/sale-title";
import { fetchAdminDataQuality, fetchValuationAdminOverview } from "@/lib/client-api";
import type {
  DataQualityPrioritySale,
  DataQualityReport,
  DataQualitySourceCoverage,
} from "@/lib/data-quality-monitor";

const QUALITY_REPORT_QUERY_KEY = ["admin-quality-report"] as const;
const VALUATION_OVERVIEW_QUERY_KEY = ["admin-valuation-overview"] as const;

const TABS = [
  { id: "indicateurs", label: "Indicateurs" },
  { id: "pepites", label: "Pépites" },
] as const;

/**
 * Vue « Qualité des données » : les indicateurs du catalogue et, en second onglet, le contrôle de la
 * règle des pépites (l'ancienne adresse /admin/pepites redirige vers cet onglet).
 */
export function AdminQualityPage() {
  const [tab, select] = useAdminTabParam(TABS, "indicateurs");
  const { isRefreshing, refresh } = useAdminRefresh([
    QUALITY_REPORT_QUERY_KEY[0],
    VALUATION_OVERVIEW_QUERY_KEY[0],
    CATALOGUE_QUALITY_QUERY_KEY[0],
    PEPITES_QUERY_KEY[0],
  ]);

  return (
    <AdminShell
      title="Qualité des données"
      onRefresh={() => void refresh()}
      isRefreshing={isRefreshing}
    >
      <div className="max-w-[92rem] space-y-6">
        <AdminTabs label="Rubriques de la qualité" tabs={TABS} active={tab} onSelect={select} />
        {tab ? (
          <AdminTabPanel tab={tab}>
            {tab === "indicateurs" ? <QualityIndicators /> : <AdminPepitesPanel />}
          </AdminTabPanel>
        ) : null}
      </div>
    </AdminShell>
  );
}

function QualityIndicators() {
  const qualityQuery = useQuery({
    queryKey: QUALITY_REPORT_QUERY_KEY,
    queryFn: fetchAdminDataQuality,
    staleTime: 60_000,
  });
  const qualityReport = qualityQuery.data;
  const {
    data: valuationOverview,
    isLoading: valuationLoading,
    error: valuationError,
  } = useQuery({
    queryKey: VALUATION_OVERVIEW_QUERY_KEY,
    queryFn: fetchValuationAdminOverview,
    staleTime: 60_000,
  });
  const weakSales = qualityReport?.prioritySales ?? [];

  return (
    <div className="space-y-4">
      {qualityQuery.error ? (
        <AdminQueryErrorNotice
          error={qualityQuery.error}
          fallback="Indicateurs indisponibles"
          hasData={Boolean(qualityReport)}
          isRetrying={qualityQuery.isFetching}
          onRetry={() => void qualityQuery.refetch()}
        />
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <AdminPanel className="p-5">
          <AdminSectionHeading
            title="Dossiers à reprendre en priorité"
            description="Parmi les 500 premières ventes, classées par date."
          />
          <div className="mt-4 divide-y divide-brand-navy/10">
            {qualityQuery.isPending ? (
              <p role="status" className="text-sm text-ink-soft">
                Chargement des dossiers…
              </p>
            ) : qualityQuery.error && !qualityReport ? (
              <p role="status" className="text-sm text-danger">
                Les dossiers prioritaires n’ont pas pu être vérifiés.
              </p>
            ) : weakSales.length === 0 ? (
              <p className="text-sm text-ink-soft">Aucun dossier à reprendre.</p>
            ) : (
              weakSales.map((sale) => <WeakSaleLine key={sale.id} sale={sale} />)
            )}
          </div>
        </AdminPanel>

        <AdminPanel className="p-5">
          <AdminSectionHeading
            title="Taux de remplissage"
            description={
              qualityReport ? `Sur ${qualityReport.sampleSize} ventes du catalogue.` : undefined
            }
          />
          <dl className="mt-4 divide-y divide-brand-navy/10 text-sm">
            {qualityIndicators(qualityReport).map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3 py-2">
                <dt className="text-ink-soft">{label}</dt>
                <dd className="font-semibold tabular-nums text-brand-navy">{value}</dd>
              </div>
            ))}
          </dl>
        </AdminPanel>
      </div>

      <AdminCatalogueQualityPanel />

      <AdminPanel className="p-5">
        <AdminSectionHeading title="Qualité par source" />
        <div className="mt-4 overflow-x-auto">
          <div className="grid min-w-[860px] grid-cols-[1.2fr_repeat(6,0.7fr)] gap-3 border-b border-brand-navy/10 px-3 py-2 text-xs font-semibold text-ink-soft">
            <span>Source</span>
            <span>Annonces</span>
            <span>Surface</span>
            <span>GPS</span>
            <span>Documents</span>
            <span>Occupation</span>
            <span>Confiance</span>
          </div>
          <div className="divide-y divide-brand-navy/10">
            {(qualityReport?.sourceCoverage ?? []).map(sourceCoverageToQuality).map((source) => (
              <SourceQualityLine key={source.name} source={source} />
            ))}
          </div>
        </div>
      </AdminPanel>

      <AdminPanel className="p-5">
        <AdminSectionHeading
          title="Estimations de prix"
          action={
            valuationOverview?.runtime.status === "healthy" ? (
              <span className="text-sm text-ink-soft">Fonctionnement normal</span>
            ) : valuationOverview ? (
              <AdminPill tone="warning">
                {valuationOverview.runtime.status === "degraded"
                  ? "Écarts à examiner"
                  : "Activité inconnue"}
              </AdminPill>
            ) : null
          }
        />
        {valuationError ? (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-danger/30 bg-danger-tint p-4 text-sm text-danger"
          >
            {valuationOverview
              ? "Actualisation des estimations impossible. Les dernières données reçues restent affichées."
              : "Le diagnostic des estimations est indisponible. Réessayez avec Actualiser."}
          </p>
        ) : null}
        <dl className="mt-4 grid gap-4 md:grid-cols-3">
          <QualityMetric
            label="Estimations 24 h"
            value={
              valuationLoading
                ? "…"
                : valuationOverview
                  ? String(valuationOverview.runtime.estimates)
                  : "—"
            }
          />
          <QualityMetric
            label="Avec le modèle appris"
            value={formatPercent(valuationOverview?.runtime.hybridSharePct, 1)}
          />
          <QualityMetric
            label="Estimations exploitables"
            value={formatPercent(valuationOverview?.runtime.actionableSharePct, 1)}
          />
        </dl>
        {valuationOverview?.runtime.driftSignals.length ? (
          <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-warning">
            {valuationOverview.runtime.driftSignals.map((signal) => (
              <li key={signal}>{signal}</li>
            ))}
          </ul>
        ) : null}
        <ul className="mt-4 divide-y divide-brand-navy/10">
          {(valuationOverview?.activeModels ?? []).map((model) => (
            <li key={model.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <strong className="text-sm text-foreground">{model.segment}</strong>
                {model.promotionGate.passes ? null : (
                  <AdminPill tone="danger">Précision insuffisante</AdminPill>
                )}
              </div>
              <p className="mt-1 text-sm text-ink-soft">
                {model.version} · erreur médiane {formatPercent(model.metrics.testMedianApePct, 1)}{" "}
                · couverture {formatPercent(model.metrics.intervalCoveragePct, 1)}
              </p>
            </li>
          ))}
        </ul>
      </AdminPanel>
      <AdminSaleFeedbackPanel
        signals={["points_to_verify", "market_gap_band"]}
        title="Retours « Pas pertinent » par vente : points à vérifier et écart au marché"
      />
    </div>
  );
}

function QualityMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums text-brand-navy">{value}</dd>
    </div>
  );
}

function WeakSaleLine({ sale }: { sale: DataQualityPrioritySale }) {
  return (
    <Link
      href={saleDetailPath(sale.id)}
      className="flex items-center justify-between gap-4 py-3 text-sm transition hover:text-gold-text"
    >
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">
          {saleDisplayTitle(sale, sale.city ?? sale.id)}
        </span>
        <span className="text-xs text-muted-foreground">{sale.flags.join(" · ")}</span>
      </span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {formatShareAsPercent(sale.score_confidence)}
      </span>
    </Link>
  );
}

type SourceQuality = {
  name: string;
  total: number;
  withSurface: number;
  withGps: number;
  withDocs: number;
  withOccupation: number;
  avgConfidence: string;
  weakCount: number;
};

function SourceQualityLine({ source }: { source: SourceQuality }) {
  return (
    <div className="grid min-w-[860px] grid-cols-[1.2fr_repeat(6,0.7fr)] gap-3 px-3 py-3 text-sm">
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">{source.name}</span>
        <span className="text-xs text-muted-foreground">
          {source.weakCount} dossier{source.weakCount > 1 ? "s" : ""} à reprendre
        </span>
      </span>
      <span className="tabular-nums text-muted-foreground">{source.total}</span>
      <QualityPill value={pct(source.withSurface, source.total)} />
      <QualityPill value={pct(source.withGps, source.total)} />
      <QualityPill value={pct(source.withDocs, source.total)} />
      <QualityPill value={pct(source.withOccupation, source.total)} />
      <QualityPill value={source.avgConfidence} />
    </div>
  );
}

function QualityPill({ value }: { value: string }) {
  const numeric = parseInt(value, 10);
  // Valeur absente (« — ») : ni bonne ni mauvaise.
  const tone = !Number.isFinite(numeric)
    ? "neutral"
    : numeric >= 75
      ? "success"
      : numeric >= 50
        ? "warning"
        : "danger";
  return <AdminPill tone={tone}>{value}</AdminPill>;
}

/** Taux du catalogue ; « — » tant que le rapport n'est pas lu, jamais « 0 % ». */
function qualityIndicators(report: DataQualityReport | undefined): Array<[string, string]> {
  const count = (key: string) =>
    [...(report?.fields ?? []), ...(report?.capabilities ?? [])].find((item) => item.key === key)
      ?.count ?? 0;
  const total = report?.sampleSize ?? 0;
  const share = (value: number | undefined) => pct(value ?? 0, total);
  return [
    ["Surface exploitable", share(count("surface"))],
    ["Occupation renseignée", share(report?.occupationCount)],
    ["Avec documents", share(count("documents"))],
    ["Documents riches", share(report?.richDocumentsCount)],
    ["Confiance moyenne", formatPercent(report?.averageConfidencePct)],
    ["Confiance d’au moins 70 %", share(report?.highConfidenceCount)],
    ["Ventes avec un risque signalé", share(report?.riskSales)],
    ["Risques avec leur source", pct(report?.sourcedRiskSales ?? 0, report?.riskSales ?? 0)],
  ];
}

function sourceCoverageToQuality(source: DataQualitySourceCoverage): SourceQuality {
  return {
    name: source.source,
    total: source.count,
    withSurface: source.count - source.missingSurface,
    withGps: source.count - source.missingLocation,
    withDocs: source.count - source.missingDocuments,
    withOccupation: source.count - source.missingOccupation,
    avgConfidence: formatPercent(source.averageConfidencePct),
    weakCount: source.weakCount,
  };
}

function pct(count: number, total: number): string {
  return total === 0 ? "—" : formatShareAsPercent(count / total);
}

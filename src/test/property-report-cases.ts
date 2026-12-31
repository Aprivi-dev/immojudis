import type { Json } from "@/integrations/supabase/types";
import type { SaleFeatureDoor } from "@/lib/entitlements.server";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE, EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES, type FeeRegimeKey } from "@/lib/fee-regime-open";
import { asRecord } from "@/lib/guards";
import type { MarketEstimate } from "@/lib/market.server";
import type { PlanEntitlements } from "@/lib/plans";
import { buildReportSnapshot } from "@/lib/property-report/analysis";
import {
  buildCeilingSnapshot,
  partialRightsCeilingNotes,
} from "@/lib/property-report/ceiling-snapshot";
import { buildPlanEntitlements } from "@/lib/property-report/entitlements";
import { computeAcquisitionCosts } from "@/lib/profitability";
import type { SavedReportRow } from "@/lib/property-report/saved-report";
import {
  buildReportRentalScenario,
  computeReportSimulation,
  type ReportSimulation,
} from "@/lib/report-simulation";
import type { AuctionSale } from "@/lib/types";

/**
 * Rapports enregistrés des ventes d'exemple, tels que `savePropertyReport` les écrit : un par
 * situation que le PDF doit savoir rendre. Le fichier de test qui les importe simule
 * `@/lib/sale-market-estimates`.
 */

export type ReportCase = {
  report: SavedReportRow;
  plan: PlanEntitlements;
  door: SaleFeatureDoor;
  regimes: readonly FeeRegimeKey[];
};

/** Date d'établissement des rapports : deux semaines avant l'audience de l'exemple de Bordeaux. */
export const REPORT_DATE = "2026-10-01T10:00:00.000Z";

const ANALYSE = buildPlanEntitlements("analyse");
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;
const bordeaux = EXAMPLE_SALE as unknown as AuctionSale;

type CaseInput = {
  sale?: AuctionSale;
  market?: MarketEstimate | null;
  partialRights?: boolean;
  door?: SaleFeatureDoor;
  regimes?: readonly FeeRegimeKey[];
  simulation?: (sale: AuctionSale, market: MarketEstimate | null) => ReportSimulation;
  sources?: Partial<Parameters<typeof buildReportSnapshot>[0]>;
  /** Rapport enregistré avec des frais au barème du tribunal pour une vente sans régime. */
  courtFees?: boolean;
};

function reportCase({
  sale = bordeaux,
  market = EXAMPLE_MARKET_ESTIMATE,
  partialRights = false,
  door = "plan",
  regimes = DEFAULT_OPEN_FEE_REGIMES,
  simulation,
  sources = {},
  courtFees = false,
}: CaseInput = {}): ReportCase {
  const plan = door === "plan" ? ANALYSE : buildPlanEntitlements("decouverte");
  const ceiling = buildCeilingSnapshot(sale, market, {}, DEFAULT_OPEN_FEE_REGIMES);
  if (simulation) {
    const input = simulation(sale, market);
    Object.assign(ceiling, computeReportSimulation(sale, market, input, DEFAULT_OPEN_FEE_REGIMES), {
      personalSimulation: input,
    });
  }
  if (courtFees) {
    ceiling.acquisition = computeAcquisitionCosts({ price: sale.starting_price_eur ?? 0 });
  }
  if (partialRights) Object.assign(ceiling, partialRightsCeilingNotes(ceiling));
  const snapshot = buildReportSnapshot({
    sale,
    marketEstimate: market,
    partialRights,
    activeComparables: { scopeLabel: "Même ville", sales: [] },
    cadastreParcels: [],
    dpeDiagnostics: [],
    urbanPlanningSignals: [],
    valuationBacktest: null,
    ceilingSnapshot: ceiling,
    plan,
    door,
    ...sources,
  });
  return {
    report: {
      id: "a1b2c3d4-0000-4000-8000-00000000beef",
      user_id: "user-1",
      sale_id: sale.id,
      report_kind: "opportunity",
      export_count: 0,
      last_exported_at: null,
      report_snapshot: json(snapshot),
      market_snapshot: json(market),
      environmental_snapshot: null,
      ceiling_snapshot: json(ceiling),
      share_enabled: false,
      shared_at: null,
      share_expires_at: null,
      share_view_count: 0,
      created_at: REPORT_DATE,
      updated_at: REPORT_DATE,
    },
    plan,
    door,
    regimes,
  };
}

function withSnapshot(
  base: ReportCase,
  reshape: (snapshot: Record<string, unknown>) => Record<string, unknown>,
  ceiling?: (ceiling: Record<string, unknown>) => Record<string, unknown>,
): ReportCase {
  const { report } = base;
  return {
    ...base,
    report: {
      ...report,
      report_snapshot: json(reshape(asRecord(report.report_snapshot))),
      ceiling_snapshot: ceiling
        ? json(ceiling(asRecord(report.ceiling_snapshot)))
        : report.ceiling_snapshot,
    },
  };
}

const vacant: AuctionSale = {
  ...bordeaux,
  occupancy_status: "vacant",
  starting_price_eur: 160_000,
  source_blocks: { ...bordeaux.source_blocks, consignation: 16_000 },
  risks: [],
};

/** Vente chez le notaire : ni pièce du tribunal, ni règle judiciaire. */
function notarySale(procedure: "notarial_auction" | "online_tender" | null): AuctionSale {
  return {
    ...vacant,
    sale_venue_type: "notary",
    sale_legal_framework: "voluntary",
    sale_procedure: null,
    sale_conditions: procedure ? { procedure } : null,
    source_blocks: { usage: "Habitation", dpe_classe: "D", etat: "Rafraîchissement à prévoir" },
    tribunal: "Étude notariale de Bordeaux",
    tribunal_name: "Étude notariale de Bordeaux",
  } as unknown as AuctionSale;
}

const personalSimulation = (sale: AuctionSale, market: MarketEstimate | null): ReportSimulation => {
  const choices: ReportSimulation["choices"] = {
    project: "louer",
    profile: "prudent",
    works: { key: "devis", amount: 30_000 },
    occupation: "occupe",
    fpt: 6_000,
  };
  const planned = buildCeilingSnapshot(sale, market, choices, DEFAULT_OPEN_FEE_REGIMES);
  return {
    version: 2,
    choices,
    expectedMaxBid: planned.maxBid ?? 0,
    rentalScenario:
      buildReportRentalScenario({
        draft: {
          monthlyRent: "980",
          vacancyRatePct: "5",
          annualNonRecoverableCharges: "1200",
          annualPropertyTax: "",
          annualLandlordInsurance: "240",
        },
        acquisitionCost: 170_000,
        monthlyDebtService: 640,
      }) ?? undefined,
  };
};

const LONG_WORDS =
  "La clause particulière du cahier renvoie à une servitude de passage dont le tracé reste à confirmer sur place. ";

const SHARED_EXTRACT = "Constat du diagnostiqueur joint au dossier, à relire.";

const CASES = {
  bordeaux: () => reportCase(),
  nantes: () =>
    reportCase({
      sale: EXAMPLE_SALE_RECORDS.nantes.sale,
      market: EXAMPLE_SALE_RECORDS.nantes.marketEstimate,
    }),
  toulouse: () =>
    reportCase({
      sale: EXAMPLE_SALE_RECORDS.toulouse.sale,
      market: EXAMPLE_SALE_RECORDS.toulouse.marketEstimate,
    }),
  /** Bien libre, écart au marché affiché, et toutes les bases raccordées. */
  libre: () =>
    reportCase({
      sale: vacant,
      sources: {
        activeComparables: {
          scopeLabel: "Même ville",
          sales: [EXAMPLE_SALE_RECORDS.nantes.sale, bordeaux].map((sale, index) => ({
            ...sale,
            id: `33333333-3333-4333-8333-33333333333${index}`,
            city: "Bordeaux",
            department: "Gironde",
            postal_code: "33000",
          })),
        },
        cadastreParcels: [
          {
            parcelKey: "33063000KP0123",
            parcelId: "33063000KP0123",
            codeInsee: "33063",
            department: "33",
            city: "Bordeaux",
            section: "KP",
            parcelNumber: "123",
            surfaceM2: 214,
            centroidLat: 44.8378,
            centroidLng: -0.5792,
            matchKind: "address",
            confidence: 0.9,
            sourceApi: "API Carto",
          },
        ],
        dpeDiagnostics: [
          {
            diagnosticNumber: "2133E0178774F",
            dpeClass: "E",
            gesClass: "B",
            establishedAt: "2025-05-10",
            validUntil: "2035-05-09",
            propertyType: "appartement",
            address: "12 rue de l'Exemple 33000 Bordeaux",
            city: "Bordeaux",
            postalCode: "33000",
            inseeCode: "33063",
            department: "33",
            surfaceM2: 68,
            energyConsumptionKwhM2Year: 212,
            emissionsKgCo2M2Year: 9,
            latitude: 44.8378,
            longitude: -0.5792,
            matchKind: "address",
            confidence: 0.95,
            sourceApi: "ADEME DPE Open Data",
          },
        ],
        urbanPlanningSignals: [
          {
            signalKey: "servitude-1",
            signalKind: "servitude",
            label: "Servitude de passage",
            status: "documented",
            priority: "high",
            sourceName: "Cahier des conditions de vente - exemple fictif",
            sourceKind: "document",
            documentUrl: null,
            documentLabel: "Cahier des conditions de vente - exemple fictif",
            documentType: "cahier_conditions_vente",
            pageNumber: 12,
            excerpt: "Servitude de passage au profit du lot voisin, sur la cour commune.",
            action: "Faire préciser l'emprise de la servitude.",
            confidence: 0.8,
          },
        ],
      },
    }),
  offres: () => reportCase({ sale: notarySale("online_tender") }),
  bougie: () => reportCase({ sale: notarySale("notarial_auction") }),
  /** Vente chez le notaire dont l'annonce ne dit pas le mode : aucun régime de frais, aucun plafond. */
  "notaire-sans-mode": () => reportCase({ sale: notarySale(null) }),
  /** La même vente, enregistrée avec des frais, un coût et un rendement au barème du tribunal. */
  "notaire-sans-mode-ancien": () => reportCase({ sale: notarySale(null), courtFees: true }),
  "notaire-sans-mode-occupe": () =>
    reportCase({ sale: { ...notarySale(null), occupancy_status: "occupied" }, courtFees: true }),
  /** La même vente, avec une estimation figée que le rapport ne tient pas pour fiable. */
  "notaire-sans-mode-fragile": () =>
    reportCase({
      sale: notarySale(null),
      market: { ...EXAMPLE_MARKET_ESTIMATE, actionable: false },
      courtFees: true,
    }),
  "licitation-notaire": () =>
    reportCase({
      sale: { ...notarySale("notarial_auction"), sale_legal_framework: "judicial_partition" },
    }),
  domaniale: () =>
    reportCase({
      sale: { ...notarySale(null), sale_venue_type: "state", sale_legal_framework: "unknown" },
    }),
  debloquee: () => reportCase({ door: "unlock" }),
  "droit-partiel": () => reportCase({ market: null, partialRights: true }),
  "regime-ferme": () =>
    reportCase({ sale: notarySale("online_tender"), regimes: ["tribunal", "notary_auction"] }),
  "plafond-sous-mise-a-prix": () =>
    reportCase({ sale: { ...bordeaux, starting_price_eur: 210_000 } }),
  "audience-passee": () =>
    reportCase({ sale: { ...bordeaux, sale_date: "2026-09-17T09:30:00+02:00" } }),
  "scenario-personnel": () => reportCase({ simulation: personalSimulation }),
  /** Les risques tels que la collecte les nomme : une famille pour type, le sujet dans le libellé. */
  risques: () =>
    reportCase({
      sale: {
        ...bordeaux,
        risks: [
          ["physical", "amiante", SHARED_EXTRACT, 3],
          ["physical", "termites", SHARED_EXTRACT, 3],
          ["physical", "plomb", null, 3],
          ["physical", "DPE", null, 1],
          ["physical", "travaux", "Toiture à refaire, infiltrations visibles.", 4],
          ["legal", "copropriété", SHARED_EXTRACT, 3],
          ["legal", "servitude", null, 2],
          ["legal", "occupation", "Présence d'un locataire.", 5],
        ].map(([risk_type, risk_label, evidence, severity]) => ({
          risk_type,
          risk_label,
          evidence,
          severity,
          confidence: 0.8,
        })) as AuctionSale["risks"],
      },
    }),
  /** Rapport enregistré avant les clés d'étapes, de points et de contrôles. */
  ancien: () =>
    withSnapshot(
      reportCase(),
      (snapshot) => {
        const analysis = asRecord(snapshot.analysis);
        const withoutKeys = (value: unknown, list: string) => {
          const record = asRecord(value);
          const items = Array.isArray(record[list]) ? record[list] : [];
          return {
            ...record,
            [list]: items.map((item) => {
              const { key: _key, ...rest } = asRecord(item);
              return rest;
            }),
          };
        };
        return {
          ...snapshot,
          analysis: {
            ...analysis,
            audienceReadinessAnalysis: withoutKeys(analysis.audienceReadinessAnalysis, "checklist"),
            legalAttentionAnalysis: withoutKeys(analysis.legalAttentionAnalysis, "items"),
            valuationAudit: withoutKeys(analysis.valuationAudit, "checkpoints"),
          },
        };
      },
      (ceiling) => ({
        ...ceiling,
        regime: undefined,
        label: undefined,
        steps: (Array.isArray(ceiling.steps) ? ceiling.steps : []).map((step) => {
          const { key: _key, ...rest } = asRecord(step);
          return rest;
        }),
      }),
    ),
  vide: () => {
    const base = reportCase();
    return {
      ...base,
      report: {
        ...base.report,
        report_snapshot: json({ sale: { title: "Maison" }, analysis: {} }),
        market_snapshot: null as unknown as Json,
        ceiling_snapshot: json({ available: false, reason: "données incomplètes" }),
      },
    };
  },
  "textes-longs": () =>
    reportCase({
      sale: {
        ...bordeaux,
        title:
          "Ensemble immobilier comprenant une maison d'habitation, ses dépendances et un terrain attenant avec accès par la cour commune à Bordeaux",
        tribunal: "Tribunal judiciaire de Bordeaux, chambre des saisies immobilières, salle 4",
        risks: (bordeaux.risks ?? []).map((risk) => ({
          ...risk,
          evidence: LONG_WORDS.repeat(8),
          occurrences: (risk.occurrences ?? []).map((occurrence) => ({
            ...occurrence,
            excerpt: LONG_WORDS.repeat(20),
          })),
        })),
      },
    }),
} satisfies Record<string, () => ReportCase>;

export type ReportCaseName = keyof typeof CASES;
export const REPORT_CASE_NAMES = Object.keys(CASES) as ReportCaseName[];

/** L'horloge doit être réglée sur `REPORT_DATE` : la préparation dépend de la date du calcul. */
export function buildReportCase(name: ReportCaseName): ReportCase {
  return CASES[name]();
}

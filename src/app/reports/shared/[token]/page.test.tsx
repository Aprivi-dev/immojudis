import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import SharedReportPage from "./page";
import { SharedReportUnavailableError } from "@/lib/property-report/share-unavailable";
import { NotFoundError } from "@/lib/api-errors";
import { lockedUrbanPlanningAnalysis } from "@/lib/property-report/entitlements";
const mocks = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("@/lib/property-reports", () => ({ getSharedPropertyReport: mocks.report }));

async function markup(personal: boolean | "v2", startingPrice = 50000) {
  mocks.report.mockResolvedValue({
    title: "Rapport de recette",
    updatedAt: "2026-09-09",
    sharedAt: null,
    sale: { startingPrice },
    analysis: { opportunity: { acquisitionCosts: { totalCost: 143000 } } },
    sourceTrace: [],
    limitations: [],
    ceiling: {
      available: true,
      maxBid: 244100,
      safetyDiscountPct: 8,
      basisLabel: "Médiane locale",
      ...(personal === "v2"
        ? {
            personalSimulation: {
              version: 2,
              choices: {
                project: "louer",
                profile: "prudent",
                works: { key: "devis", amount: 31000 },
                fpt: 5000,
              },
              expectedMaxBid: 244100,
            },
          }
        : personal
          ? {
              personalSimulation: {
                price: 100000,
                works: 31000,
                fpt: 5000,
                scenario: "prudent",
                manualMarketPricePerM2: null,
                expectedMaxBid: 244100,
              },
            }
          : {}),
    },
  });
  return renderToStaticMarkup(
    await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
  ).replace(/\s/g, "");
}

describe("shared personal simulation", () => {
  it("shows the saved hypotheses and simulated total alongside the same ceiling", async () => {
    const html = await markup(true);
    expect(html).toContain("Scénariopersonnelsauvegardé");
    for (const value of ["100000", "31000", "5000", "143000", "244100"])
      expect(html).toContain(value);
    expect(html).toContain("Coûtcompletauprixsimulé");
    expect(html).toContain("Médianelocale");
  });
  it("describes a scenario saved by the current engine", async () => {
    const html = await markup("v2");
    expect(html).toContain("Scénariopersonnelsauvegardé");
    for (const value of ["Louer", "Prudent", "31000", "5000"]) expect(html).toContain(value);
    expect(html).toContain("Coûtcompletàlamiseàprix");
  });
  it("shows a starting price of 0 as not communicated", async () => {
    const html = await markup(false, 0);
    expect(html).toMatch(/Miseàprix<\/p><p[^>]*>Prixnoncommuniqué</);
    expect(html).not.toMatch(/Miseàprix<\/p><p[^>]*>0€/);
  });
  it("does not invent personal inputs for a report without a saved simulation", async () => {
    expect(await markup(false)).not.toContain("Scénariopersonnelsauvegardé");
  });
});

describe("shared report of a sale by offers", () => {
  async function offersMarkup(ceiling: Record<string, unknown>, disclaimer?: string) {
    mocks.report.mockResolvedValue({
      title: "Rapport vente interactive",
      updatedAt: "2026-10-26",
      sharedAt: null,
      sale: { startingPrice: 150000, tribunal: "Étude Martin, Bordeaux" },
      analysis: {
        occupancyAnalysis: { available: true },
        audienceReadinessAnalysis: { available: true },
        opportunity: { acquisitionCosts: { totalCost: 190000 } },
      },
      sourceTrace: [],
      limitations: [],
      disclaimer,
      ceiling: {
        available: true,
        maxBid: 120000,
        regime: "notary_online",
        label: "Offre plafond (simulation)",
        scopeNote: "Hors débours et formalités du notaire.",
        reserveNotice:
          "Le vendeur n’est pas tenu de retenir la meilleure offre ; prix de réserve inconnu.",
        estimatedFeesNote: "Frais estimés, à confirmer : Honoraires de négociation.",
        safetyDiscountPct: 8,
        basisLabel: "Médiane locale",
        ...ceiling,
      },
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    ).replace(/\s/g, "");
  }

  it("uses the offer vocabulary and shows the reserve notice, the scope and the estimated fees", async () => {
    const html = await offersMarkup({
      personalSimulation: { version: 2, choices: { project: "louer" }, expectedMaxBid: 120000 },
    });
    expect(html).toContain("Premièreoffrepossible");
    expect(html).toContain("Offreplafond(simulation)");
    expect(html).toContain("Levendeurn’estpastenuderetenirlameilleureoffre;prixderéserveinconnu.");
    expect(html).toContain("Horsdébourset formalitésdunotaire.".replace(/\s/g, ""));
    expect(html).toContain("Fraisestimés,àconfirmer:Honorairesdenégociation.");
    expect(html).toContain("Coûtcompletàlapremièreoffrepossible");
    expect(html).not.toContain("Miseàprix");
    expect(html).not.toContain("avantenchère");
    expect(html).not.toContain("Enchèreplafond");
  });

  it("gives one notice, in the header: the saved one is not repeated at the foot of the page", async () => {
    const html = await offersMarkup({}, "Avertissement enregistré avant toute enchère.");
    expect(html).toContain("Vérifiezlespiècesofficiellesavecvotreavocatouvotrenotaire.");
    expect(html).not.toContain("Avertissementenregistré");
  });

  it("keeps the court wording for a report without a regime and does not invent a notice", async () => {
    const html = await offersMarkup({
      regime: undefined,
      label: undefined,
      scopeNote: null,
      reserveNotice: null,
      estimatedFeesNote: null,
    });
    expect(html).toContain("Miseàprix");
    expect(html).toContain("Enchèreplafond(simulation)");
    expect(html).not.toContain("Réservessurleplafond");
    expect(html).not.toContain("n’estpastenuderetenir");
  });

  it("does not show the notices of a ceiling that is unavailable, and says why", async () => {
    const html = await offersMarkup({
      available: false,
      maxBid: null,
      reason: "Plafond momentanément indisponible",
    });
    expect(html).toContain("Plafondmomentanémentindisponible");
    expect(html).not.toContain("Donnéesinsuffisantes");
    expect(html).not.toContain("n’estpastenuderetenir");
  });

  it("falls back on a neutral label when the unavailable ceiling gives no reason", async () => {
    const html = await offersMarkup({ available: false, maxBid: null, reason: undefined });
    expect(html).toContain("Plafondindisponible");
    expect(html).not.toContain("Donnéesinsuffisantes");
  });

  it("names neither the court nor the hearing for a sale by offers, and keeps them for the court", async () => {
    const offers = await offersMarkup({});
    expect(offers).toContain("Lieudelavente");
    expect(offers).toContain("Préparationdelavente");
    expect(offers).not.toContain("Tribunal<");
    expect(offers).not.toContain("Préparationaudience");
    const court = await offersMarkup({ regime: "tribunal", label: undefined });
    expect(court).toContain("Tribunal");
    expect(court).toContain("Préparationaudience");
  });
});

describe("shared report footer and dead link", () => {
  it("ends an open report on a single call: the free account", async () => {
    const html = await markupOf();
    expect(html.match(/<ahref=|<a[^>]*href=/g)).toHaveLength(1);
    expect(html).toContain("Créeruncompte");
  });

  it("explains a link that no longer opens instead of a 404", async () => {
    mocks.report.mockRejectedValue(new SharedReportUnavailableError());
    const html = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
    expect(html).toContain("Ce rapport n’est plus partagé");
    expect(html).toContain('href="/annonce-exemple"');
  });

  it("says an expired link expired, and a link closed by the end of the owner's offer as such", async () => {
    const render = async (error: SharedReportUnavailableError) => {
      mocks.report.mockRejectedValue(error);
      return renderToStaticMarkup(
        await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
      );
    };
    const expired = await render(new SharedReportUnavailableError("expired"));
    expect(expired).toContain("Ce lien a expiré");
    expect(expired).not.toContain("a pris fin");

    const ended = await render(new SharedReportUnavailableError("owner_plan_ended"));
    expect(ended).toContain("l’offre de la personne qui vous l’a transmis a pris fin");
    expect(ended).toContain("n’est pas supprimé");
    expect(ended).not.toContain("Ce lien a expiré");
  });

  it("offers the recipient a free account with its own sign-up reason, on the report and on a closed link", async () => {
    mocks.report.mockRejectedValue(new SharedReportUnavailableError("expired"));
    const closed = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
    const open = await markupOf();
    for (const html of [closed, open].map((markup) => markup.replace(/\s/g, ""))) {
      expect(html).toContain("Créeruncompte");
      expect(html).toContain('href="/login?mode=investor&amp;reason=rapport"');
    }
  });

  it("still answers a 404 for an unknown link", async () => {
    mocks.report.mockRejectedValue(new NotFoundError("Rapport partagé introuvable ou expiré."));
    await expect(
      SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    ).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
  });

  it("does not turn an outage into a 404: the error reaches the error page and the tracker", async () => {
    const outage = new Error("upstream request timeout");
    mocks.report.mockRejectedValue(outage);
    await expect(SharedReportPage({ params: Promise.resolve({ token: "test" }) })).rejects.toBe(
      outage,
    );
  });

  async function markupOf() {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-09-09",
      sharedAt: null,
      sale: {},
      analysis: {},
      sourceTrace: [],
      limitations: [],
      disclaimer: "Avertissement",
      ceiling: { available: false, maxBid: null },
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    ).replace(/\s/g, "");
  }
});

describe("shared report evidence", () => {
  async function evidenceMarkup(evidence: unknown, nextActions: unknown) {
    mocks.report.mockResolvedValue({
      title: "Rapport de preuves",
      updatedAt: "2026-09-09",
      sale: {},
      analysis: Object.fromEntries(
        ["dpe", "occupancyAnalysis", "renovationAnalysis"].map((key) => [
          key,
          { available: true, evidence, nextActions },
        ]),
      ),
      ceiling: {},
      sourceTrace: [],
      limitations: [],
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }

  it("keeps four evidence entries and three actions in each analysis", async () => {
    const html = await evidenceMarkup(
      Array.from({ length: 6 }, (_, index) => ({
        label: `Preuve ${index}`,
        source: "Document officiel",
        excerpt: `Extrait ${index}`,
      })),
      Array.from({ length: 5 }, (_, index) => `Démarche ${index}`),
    );
    expect(html.match(/<ul /g)).toHaveLength(6);
    expect(html.match(/Preuve 3 · Document officiel · Extrait 3/g)).toHaveLength(3);
    expect(html).not.toContain("Preuve 4");
    expect(html.match(/Démarche 2/g)).toHaveLength(3);
    expect(html).not.toContain("Démarche 3");
  });

  it("omits empty lists when saved evidence is missing or malformed", async () => {
    for (const evidence of [null, {}, [null, false, {}, { label: "   " }]]) {
      expect(await evidenceMarkup(evidence, [null, false, "", "   "])).not.toContain("<ul ");
    }
  });
});

describe("shared report notice and score labels (P5, J1)", () => {
  async function noticeMarkup(report: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-11-01T10:00:00.000Z",
      generatedAt: null,
      sharedAt: null,
      sale: {},
      analysis: {},
      sourceTrace: [],
      limitations: [],
      ceiling: { available: false, maxBid: null },
      ...report,
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }

  it("opens with the dated notice, before any figure", async () => {
    const html = await noticeMarkup({
      generatedAt: "2026-10-02T10:00:00.000Z",
      sale: { city: "Bordeaux" },
    });
    const notice =
      "Rapport indicatif calculé automatiquement le 2 octobre 2026. Ni conseil, ni recommandation d’enchérir ou de faire une offre, ni garantie de prix ou de rendement. Vérifiez les pièces officielles avec votre avocat ou votre notaire.";
    expect(html).toContain(notice);
    expect(html.indexOf(notice)).toBeLessThan(html.indexOf("Localisation"));
    expect(html.indexOf(notice)).toBeLessThan(html.indexOf("</header>"));
  });

  it("gives the notice without a date when the report has no calculation date", async () => {
    for (const generatedAt of [null, undefined, "pas une date"]) {
      const html = await noticeMarkup({ generatedAt });
      expect(html).toContain(
        "Rapport indicatif calculé automatiquement. Ni conseil, ni recommandation d’enchérir ou de faire une offre, ni garantie de prix ou de rendement. Vérifiez les pièces officielles avec votre avocat ou votre notaire.",
      );
      expect(html).not.toContain("Date à confirmer");
    }
  });

  it("shows neither the scores nor the old wording of a saved report", async () => {
    const html = await noticeMarkup({
      analysis: {
        opportunity: {
          score: 84,
          label: "Très favorable",
          rentabilityScore: { score: 66, label: "Rendement attractif", netYieldPct: 4.2 },
        },
        valuationAudit: { available: true, score: 71 },
      },
    });
    expect(html).toContain("Rendement net estimé");
    expect(html).not.toContain("/100");
    expect(html).not.toMatch(/Très favorable|Rendement attractif|Très rentable/);
  });

  it("puts the place, the date, the starting price and the ceiling first, in that order", async () => {
    const html = await noticeMarkup({
      sale: { city: "Bordeaux", saleDate: "2027-01-20T09:00:00.000Z", startingPrice: 90_000 },
      analysis: { opportunity: { estimatedMarketValue: 150_000 } },
      ceiling: { available: true, maxBid: 120_000 },
    });
    const labels = [...html.matchAll(/<p class="text-sm text-ink-soft">([^<]*)<\/p>/g)].map(
      ([, label]) => label,
    );
    expect(labels.slice(0, 5)).toEqual([
      "Localisation",
      "Date de vente",
      "Mise à prix",
      "Enchère plafond (simulation)",
      "Valeur médiane estimée",
    ]);
  });

  it("does not show the recipient how often the link was opened", async () => {
    expect(await noticeMarkup({ viewCount: 7 })).not.toContain("Vues du lien");
  });
});

describe("valeurs absentes du rapport", () => {
  async function metrics(analysis: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-12-20",
      sharedAt: null,
      sale: { startingPrice: 80_000 },
      analysis,
      sourceTrace: [],
      limitations: [],
    });
    const html = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
    return html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  }

  it("masque la case d'une valeur absente, sans prix inventé, zéro ni tiret", async () => {
    const text = await metrics({
      valuationAudit: { available: true, score: null },
      audienceReadinessAnalysis: { available: true },
      dpe: { available: true, renovationPriority: "unknown" },
      nearbyServices: { available: true, locationQuality: "missing" },
      opportunity: { rentabilityScore: { available: false, reason: "bien occupé" } },
    });

    for (const label of [
      "Échantillon DVF",
      "Écart entre la mise à prix et la valeur estimée",
      "Valeur médiane estimée",
      "Rendement brut potentiel",
      "Rendement net estimé",
      "Cashflow mensuel",
      "Frais estimés, à la mise à prix",
      "Coût complet à la mise à prix",
      "Documents",
      "Priorité travaux",
      "Urgence",
      "Visites",
    ]) {
      expect(text, label).not.toContain(`|${label}|`);
    }
    // Une occupation ou une surface inconnue change la décision : elle est dite.
    expect(text).toContain("|Occupation|Non renseignée|");
    expect(text).toContain("|Surface|Non renseignée|");
    // Quand une raison est enregistrée, elle est dite.
    expect(text).toContain("|Rentabilité|Non calculée (bien occupé)|");
    expect(text).not.toMatch(
      /Prix non communiqué|0\/100|\|0 pièce|à construire|à enrichir|à qualifier|à géocoder/i,
    );
  });

  it("dit pourquoi l'estimation manque quand une raison est enregistrée", async () => {
    const reason = "La raison enregistrée.";
    const text = await metrics({
      opportunity: { estimatedMarketValueNote: reason },
    });
    expect(text).toContain(`|Valeur médiane estimée|${reason}|`);
  });

  it("accorde les nombres", async () => {
    const counts = (count: number) => ({
      documentsCount: count,
      audienceReadinessAnalysis: {
        available: true,
        visitDates: Array.from({ length: count }, (_, index) => `visite ${index}`),
      },
    });
    expect(await metrics(counts(1))).toMatch(
      /(?=.*\|Documents\|1 pièce\|)(?=.*\|Visites\|1 mention\|)/s,
    );
    expect(await metrics(counts(2))).toMatch(
      /(?=.*\|Documents\|2 pièces\|)(?=.*\|Visites\|2 mentions\|)/s,
    );
  });

  it("garde un vrai zéro", async () => {
    const text = await metrics({
      documentsCount: 0,
      opportunity: { rentabilityScore: { cashflowMonthly: 0 } },
    });

    expect(text).toContain("|Documents|0 pièce|");
    expect(text).toMatch(/\|Cashflow mensuel\|0\s€\|/);
  });
});

describe("shared report rent source", () => {
  async function rentMarkup(rentReference: unknown) {
    mocks.report.mockResolvedValue({
      title: "Rapport loyers",
      updatedAt: "2026-11-09",
      sharedAt: null,
      sale: { startingPrice: 100000 },
      analysis: {
        opportunity: { grossYieldPct: 6.2, rentabilityScore: { netYieldPct: 4.1 }, rentReference },
      },
      sourceTrace: [],
      limitations: [],
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }

  it("credits the ANIL rent map, with its edition and a source link, beside the yield", async () => {
    const html = await rentMarkup({
      source: "anil_commune",
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    });

    expect(html).toContain(
      "Estimations ANIL, à partir des données du Groupe SeLoger et de leboncoin.",
    );
    expect(html).toContain("mise à jour du 11 décembre 2025");
    expect(html).toContain('href="https://www.data.gouv.fr/datasets/693aa2feed1bf4da603faa49"');
  });

  it("labels the yields « charges comprises » for an ANIL rent, and keeps « net » for the others", async () => {
    const anil = await rentMarkup({ source: "anil_commune", vintage: 2025 });
    expect(anil).toContain("Rendement brut potentiel, charges comprises");
    expect(anil).toContain("Rendement estimé, charges comprises");
    expect(anil).not.toContain("Rendement net estimé");

    const department = await rentMarkup({ source: "department_estimate" });
    expect(department).toContain("Rendement net estimé");
    expect(department).not.toContain("charges comprises");
  });

  it("adds no credit to a report built on the department rent, or saved before the ANIL map", async () => {
    expect(await rentMarkup({ source: "department_estimate" })).not.toContain("ANIL");
    expect(await rentMarkup(undefined)).not.toContain("ANIL");
  });
});

describe("shared report built on a presumed surface", () => {
  async function surfaceMarkup(sale: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport studio",
      updatedAt: "2026-11-15",
      sharedAt: null,
      sale: { startingPrice: 60000, ...sale },
      analysis: {
        opportunity: { estimatedMarketValue: 70000, apparentDiscountPct: 14, grossYieldPct: 6.2 },
      },
      sourceTrace: [],
      limitations: [],
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }

  it("says the presumed surface and why before the value, the gap and the yield", async () => {
    const html = await surfaceMarkup({
      surface: 20,
      surfaceKind: "estimated",
      surfaceLabel: "20 m² estimés",
    });
    const note =
      "Surface provisoire de 20\u00a0m² retenue pour les calculs : l&#x27;annonce ne publie pas la surface.";
    expect(html).toContain(note);
    expect(html.indexOf(note)).toBeLessThan(html.indexOf("Valeur médiane estimée"));
  });

  it("groups the thousands of the saved surface, and keeps the saved text without its nature", async () => {
    const saved = { surface: 1250, surfaceLabel: "1250 m²" };
    expect(await surfaceMarkup({ ...saved, surfaceKind: "recorded" })).toMatch(/>1\s250\sm²</);
    expect(await surfaceMarkup(saved)).toContain(">1250 m²<");
  });

  it("adds no mention for a measured surface, or for a report saved without the surface nature", async () => {
    for (const sale of [
      { surface: 20, surfaceKind: "recorded", surfaceLabel: "20 m²" },
      { surface: 20, surfaceLabel: "20 m² estimés" },
    ]) {
      expect(await surfaceMarkup(sale)).not.toContain("Surface provisoire");
    }
  });
});

describe("shared report DPE saved before the DPE notice", () => {
  async function dpeMarkup(dpe: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport DPE",
      updatedAt: "2026-11-01T10:00:00.000Z",
      sharedAt: null,
      viewCount: 1,
      sale: {},
      analysis: { dpe },
      sourceTrace: [],
      limitations: [],
      ceiling: {},
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }
  // `analysis.dpe` d'un rapport enregistré avant le champ `notice` (n° 47).
  const savedDpe = {
    available: true,
    class: "F",
    label: "DPE F",
    source: "source_blocks",
    status: "known",
    confidenceLabel: "Classe DPE structurée",
    impactLabel: "Point de vigilance énergétique à chiffrer.",
    renovationPriority: "high",
    evidence: [],
    nextActions: [],
  };

  it("renders the DPE section of a report saved without `notice`, with no stray value", async () => {
    const html = await dpeMarkup(savedDpe);
    expect(html).toContain("DPE et diagnostics");
    expect(html).toContain("Point de vigilance énergétique à chiffrer.");
    expect(html).not.toContain("ADEME");
    expect(html).not.toMatch(/undefined|null|NaN/);
  });

  it("still shows the notice of a report saved with it", async () => {
    const notice = "L’annonce indique DPE F ; la base ADEME indique DPE C pour cette adresse.";
    expect(await dpeMarkup({ ...savedDpe, notice })).toContain(notice);
  });
});

describe("shared report market gap", () => {
  async function analysisMarkup(analysis: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-11-01T10:00:00.000Z",
      sharedAt: null,
      sale: {},
      analysis,
      sourceTrace: [],
      limitations: [],
      ceiling: { available: false, maxBid: null },
    });
    return renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
  }

  const gapValue = (html: string) =>
    html.match(/>Écart entre la mise à prix et la valeur estimée<\/p><p[^>]*>([^<]*)<\/p>/)?.[1];

  it.each([
    [20, "20 % sous la valeur estimée (base DVF)"],
    [-15, "15 % au-dessus de la valeur estimée (base DVF)"],
    [0, "0 %"],
  ])("writes the direction of a gap of %s, as an absolute value", async (pct, value) => {
    const html = await analysisMarkup({ opportunity: { apparentDiscountPct: pct } });
    expect(gapValue(html)).toBe(value);
  });

  it("shows the current label of the gap check of a report saved under the old one", async () => {
    const html = await analysisMarkup({
      valuationAudit: {
        available: true,
        checkpoints: [
          {
            key: "deviation",
            label: "Décote vs marché",
            status: "watch",
            detail: "5 % sous la médiane DVF.",
          },
          { key: "sample_size", label: "Taille d'échantillon", status: "ok", detail: "40." },
        ],
        riskFlags: ["Décote vs marché", "Rayon de marché"],
      },
    });
    expect(html).toContain("À surveiller · Mise à prix vs médiane DVF · 5 % sous la médiane DVF.");
    expect(html).toContain("OK · Taille d&#x27;échantillon · 40.");
    expect(html).toContain("Points à risque : Mise à prix vs médiane DVF · Rayon de marché");
    expect(html).not.toMatch(/décote/i);
  });

  it("shows the current phrases of a report saved before their renaming, never « décote »", async () => {
    const { buildPublicSharedPropertyReport } =
      await vi.importActual<typeof import("@/lib/property-reports")>("@/lib/property-reports");
    const report = buildPublicSharedPropertyReport({
      id: "report-old",
      report_kind: "opportunity",
      report_snapshot: {
        plan: "analyse",
        sale: { city: "Bordeaux" },
        analysis: {
          valuationAudit: {
            available: true,
            checkpoints: [
              {
                key: "deviation",
                label: "Décote vs marché",
                status: "missing",
                detail: "Mise à prix, surface ou médiane incomplète.",
                action: "Compléter ces données avant de qualifier la décote apparente.",
              },
            ],
            decisionImpact:
              "Utiliser la médiane comme repère, mais appliquer une décote de prudence avant le plafond.",
            nextActions: ["Compléter ces données avant de qualifier la décote apparente."],
            limitations: ["Sans référence marché, toute décote apparente reste indicative."],
          },
          renovationAnalysis: {
            available: true,
            decisionImpact:
              "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber toute la décote.",
          },
          neighborhoodAnalysis: {
            available: true,
            decisionImpact:
              "Croiser marché, services, façade/rue et signaux source pour ajuster décote, liquidité et stratégie de plafond.",
          },
        },
        sourceTraceability: { entries: [], limitations: [], complianceNotice: "Notice" },
      },
      market_snapshot: {},
      environmental_snapshot: null,
      ceiling_snapshot: { available: false },
      shared_at: null,
      share_expires_at: null,
      share_view_count: 0,
      updated_at: "2026-11-01T10:00:00.000Z",
    });
    mocks.report.mockResolvedValue(report);
    const html = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );

    for (const phrase of [
      "Action : Compléter ces données avant de comparer la mise à prix à la médiane DVF.",
      "Sans référence marché, tout écart avec le marché reste indicatif.",
    ]) {
      expect(html).toContain(phrase);
    }
    // Phrases servies par l'API, que la page n'affiche pas.
    const served = JSON.stringify(report);
    for (const phrase of [
      "Utiliser la médiane comme repère, mais prévoir une marge de sécurité avant le plafond.",
      "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.",
      "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et stratégie de plafond.",
    ]) {
      expect(served).toContain(phrase);
      expect(html).not.toContain(phrase);
    }
    expect(html).not.toMatch(/décote/i);
  });
});

describe("confidence and reserves of the shared analyses", () => {
  async function analysisMarkup(
    analysis: Record<string, unknown>,
    report: Record<string, unknown> = {},
  ) {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-10-26",
      sharedAt: null,
      sale: {},
      analysis,
      sourceTrace: [],
      limitations: [],
      ceiling: {},
      ...report,
    });
    const page = await SharedReportPage({ params: Promise.resolve({ token: "test" }) });
    return renderToStaticMarkup(page).replace(/<[^>]*>/g, " ");
  }

  const ANALYSES = [
    "activeComparablesAnalysis",
    "cadastralAnalysis",
    "dpe",
    "renovationAnalysis",
    "urbanPlanningAnalysis",
    "streetFacadeAnalysis",
    "neighborhoodAnalysis",
    "demographicAnalysis",
    "nearbyServices",
    "occupancyAnalysis",
    "auctionCostAnalysis",
  ];

  it.each(ANALYSES)("gives the confidence of %s only when it was saved", async (name) => {
    const analysis = { available: true, status: "documented", summary: "Synthèse" };
    const known = await analysisMarkup({
      [name]: { ...analysis, confidenceLabel: "Indice à confirmer" },
    });
    expect(known).toContain("Confiance : Indice à confirmer");
    expect(await analysisMarkup({ [name]: analysis })).not.toContain("Confiance :");
  });

  it("gives no confidence for an analysis the plan does not open", async () => {
    const locked = await analysisMarkup({ urbanPlanningAnalysis: lockedUrbanPlanningAnalysis() });
    expect(locked).toContain("Urbanisme, permis et servitudes");
    expect(locked).not.toContain("Confiance :");
  });

  it("closes « À vérifier » with the reserve of the review, saved or default", async () => {
    const saved = await analysisMarkup({
      legalAttentionAnalysis: {
        available: true,
        confidenceLabel: "Revue à compléter",
        disclaimer: "Ne constitue pas un avis juridique.",
      },
    });
    expect(saved).toContain("Niveau de revue : Revue à compléter");
    expect(saved).toContain("Ne constitue pas un avis juridique.");
    expect(await analysisMarkup({ legalAttentionAnalysis: { available: true } })).toContain(
      "Revue opérationnelle, sans avis juridique.",
    );
    // Un rapport ancien, avec ses seuls points, n'a pas eu cette revue.
    const old = await analysisMarkup({ legalAttentionPoints: ["Lire le cahier"] });
    expect(old).toContain("Lire le cahier");
    expect(old).not.toContain("Revue opérationnelle");
  });

  it("gives the sharing date when it is known", async () => {
    const shared = {
      generatedAt: "2026-10-20T10:00:00.000Z",
      sharedAt: "2026-12-01T10:00:00.000Z",
    };
    expect(await analysisMarkup({}, shared)).toMatch(
      /Rapport partagé Immojudis, partagé le 1(er)? décembre 2026/,
    );
    expect(await analysisMarkup({})).not.toContain("partagé le");
  });
});

describe("plafond, frais et points du rapport partagé", () => {
  async function shared(analysis: Record<string, unknown>, ceiling: Record<string, unknown>) {
    mocks.report.mockResolvedValue({
      title: "Rapport",
      updatedAt: "2026-12-20",
      sharedAt: null,
      sale: { startingPrice: 95_000 },
      analysis,
      ceiling,
      sourceTrace: [],
      limitations: [],
    });
    const html = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
    );
    return html
      .replace(/<[^>]+>/g, "|")
      .replace(/\|+/g, "|")
      .replace(/[\u00a0\u202f]/g, " ");
  }

  it("dit que les travaux ne sont pas déduits et sur quel prix les frais sont estimés", async () => {
    const text = await shared(
      {
        opportunity: { acquisitionCosts: { acquisitionFeesTotal: 15_200, totalCost: 110_200 } },
      },
      { available: true, maxBid: 172_000, worksNote: "Travaux non déduits." },
    );
    expect(text).toContain("|Travaux non déduits.|");
    expect(text).toContain("|Frais estimés, à la mise à prix|15 200 €|");
    expect(text).toContain("|Coût complet à la mise à prix|110 200 €|");
  });

  it("montre tous les points à vérifier et toute la préparation", async () => {
    const items = (name: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ label: `${name} n° ${index + 1}` }));
    const text = await shared(
      {
        audienceReadinessAnalysis: { available: true, checklist: items("Étape", 14) },
        legalAttentionAnalysis: { available: true, items: items("Point", 12) },
      },
      { available: false },
    );
    expect(text.match(/Étape n° \d+/g)).toHaveLength(14);
    expect(text.match(/Point n° \d+/g)).toHaveLength(12);
  });
});

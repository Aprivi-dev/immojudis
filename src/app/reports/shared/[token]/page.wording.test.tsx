import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPublicSharedPropertyReport } from "@/lib/property-reports";
import { REPORT_DATE, buildReportCase, type ReportCaseName } from "@/test/property-report-cases";
import SharedReportPage from "./page";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));
const shared = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/property-reports", async (original) => ({
  ...(await original<typeof import("@/lib/property-reports")>()),
  getSharedPropertyReport: shared.read,
}));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(REPORT_DATE), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function pageText(name: ReportCaseName): Promise<string> {
  const { report, regimes } = buildReportCase(name);
  shared.read.mockResolvedValue(buildPublicSharedPropertyReport(report, regimes));
  const html = renderToStaticMarkup(
    await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
  );
  return html.replace(/&#x27;/g, "'").replace(/<[^>]+>/g, "\n");
}

const wordsOf = (text: string, words: RegExp) =>
  text.split("\n").filter((line) => words.test(line));

describe("page partagée d'une vente chez le notaire", () => {
  it.each(["offres", "bougie", "notaire-sans-mode", "licitation-notaire"] as const)(
    "sans mot du tribunal : %s",
    async (name) => {
      const text = await pageText(name);
      expect(text).toContain("avant la vente");
      expect(wordsOf(text, /audience|adjudicataire|frais taxés|saisie|^Tribunal$/i)).toEqual([]);
    },
  );

  it("par offres : ni mise à prix, ni enchère, ni surenchère", async () => {
    const lines = wordsOf(await pageText("offres"), /mise à prix|enchère/i);
    expect(lines).toEqual([]);
  });
});

describe("page partagée d'une vente sans régime de frais", () => {
  it.each([
    "notaire-sans-mode",
    "notaire-sans-mode-ancien",
    "licitation-notaire",
    "domaniale",
  ] as const)("frais et rendement non calculés, avec la raison : %s", async (name) => {
    const text = await pageText(name);
    expect(text).toContain("Non calculés (frais inconnus pour ce type de vente)");
    expect(text).toContain("Non calculée (frais inconnus pour ce type de vente)");
    expect(text).not.toMatch(
      /frais simulés|Émoluments|Droits estimés|Coût complet|Rendement (?:brut|net|estimé)|Cashflow|pour calculer le plafond/,
    );
  });

  it("un rapport déjà enregistré se lit comme un rapport neuf", async () => {
    expect(await pageText("notaire-sans-mode-ancien")).toBe(await pageText("notaire-sans-mode"));
  });

  it("garde les frais d'un régime connu", async () => {
    const text = await pageText("bougie");
    expect(text).toMatch(/Frais estimés, à la mise à prix\n+[\d\s]+€/);
    expect(text).not.toContain("frais inconnus");
  });
});

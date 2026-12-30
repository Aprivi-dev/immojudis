// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatScaleDate } from "@/components/fees-simulator/scale-date";
import { EMOLUMENT_SCALE_DATE } from "@/lib/profitability";
import Page, { metadata } from "./page";

const SITE_SUFFIX = " - Immojudis";

afterEach(() => vi.unstubAllEnvs());

describe("page /simulateur-frais-encheres", () => {
  it("rend côté serveur un seul h1 et la mention de barème datée, une seule fois", () => {
    const html = renderToString(<Page />);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Simulateur de frais d’enchères<\/h1>/);
    expect(html.replaceAll("<!-- -->", "")).toContain(
      `au barème du ${formatScaleDate(EMOLUMENT_SCALE_DATE)}`,
    );
    expect(html.match(/Estimation indicative/g)).toHaveLength(1);
    expect(html).toContain("cahier des conditions de vente");
  });

  it("propose le simulateur, les ventes et la fiche exemple", () => {
    const html = renderToString(<Page />);
    expect(html).toContain('aria-live="polite"');
    expect(html.match(/href="\/sales"[^>]*>\s*Voir les ventes/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/annonce-exemple"[^>]*>\s*Voir une fiche exemple/);
    expect(html).not.toMatch(/href="\/offres"/);
  });

  it("détaille dans le résultat ce qui s'ajoute au prix", () => {
    const html = renderToString(<Page />).replaceAll("<!-- -->", "");
    expect(html).toContain("Émoluments des avocats (TTC)");
    expect(html).toContain("Droits de mutation");
    expect(html).toContain("Frais préalables de la procédure");
  });

  it("propose d'être prévenu des ventes de son département, chargé à la demande", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/app/simulateur-frais-encheres/page.tsx", "utf8");
    expect(source).toContain('from "@/components/DepartmentAlertProposalLazy"');
    expect(source).toContain("<DepartmentAlertProposal");
  });

  it("relie les frais à l'enchère plafond, et dit qui ouvre ce calcul", () => {
    const html = renderToString(<Page />)
      .replaceAll("<!-- -->", "")
      .replace(/\s+/g, " ");
    expect(html).toContain(
      "elle part de la valeur estimée du bien et en déduit, selon vos hypothèses, l’enchère à ne pas dépasser. Ce calcul existe pour les ventes au tribunal ou chez le notaire : le compte gratuit l’ouvre sur la première fiche que vous ouvrez une fois connecté, l’offre Analyse sur toutes.",
    );
  });

  it("nomme, sur la page aussi, les seules ventes dont le calcul est ouvert", () => {
    vi.stubEnv("CEILING_FEE_REGIMES_OPEN", "tribunal");
    const html = renderToString(<Page />).replaceAll("<!-- -->", "");
    expect(html).toContain("Ce calcul existe pour les ventes au tribunal :");
  });

  it("propose les trois calculs, le calcul direct étant celui du rendu serveur", () => {
    const html = renderToString(<Page />);
    expect(html).toMatch(/Que voulez-vous calculer\s\?/);
    expect(html).toContain("Prix maximal pour mon budget");
    expect(html).toContain("Montant d’une surenchère");
    expect(html).toMatch(/<input(?=[^>]*value="cost")(?=[^>]*checked)[^>]*>/);
    expect(html).not.toMatch(/<input(?=[^>]*value="budget")(?=[^>]*checked)[^>]*>/);
    expect(html).toContain("Détail du coût");
  });

  it("déclare des métadonnées dans les limites SEO, avec canonical", () => {
    expect(String(metadata.title).length + SITE_SUFFIX.length).toBeLessThanOrEqual(60);
    const description = String(metadata.description);
    expect(description.length).toBeGreaterThanOrEqual(140);
    expect(description.length).toBeLessThanOrEqual(155);
    expect(metadata.alternates?.canonical).toBe("/simulateur-frais-encheres");
  });
});

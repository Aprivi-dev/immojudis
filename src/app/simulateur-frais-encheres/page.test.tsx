// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatScaleDate } from "@/components/fees-simulator/scale-date";
import { EMOLUMENT_SCALE_DATE } from "@/lib/profitability";
import Page, { metadata } from "./page";

const SITE_SUFFIX = " - Immojudis";

afterEach(() => vi.unstubAllEnvs());

describe("page /simulateur-frais-encheres", () => {
  it("rend côté serveur un seul h1 et la mention de barème datée", () => {
    const html = renderToString(<Page />);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("Combien coûte vraiment un bien adjugé ?");
    expect(html).toContain(`Barème au ${formatScaleDate(EMOLUMENT_SCALE_DATE)}`);
    expect(html).toContain("Estimation indicative");
    expect(html).toContain("cahier des conditions de vente");
  });

  it("propose le simulateur et les deux appels à l'action", () => {
    const html = renderToString(<Page />);
    expect(html).toContain('aria-live="polite"');
    expect(html).toMatch(/href="\/sales"[^>]*>\s*Trouver une vente/);
    // « Fixer son enchère plafond » ne mène plus à la page des offres : il essaie l'exemple.
    expect(html).not.toMatch(/href="\/offres"[^>]*>\s*Fixer son enchère plafond/);
    expect(html).toMatch(
      /href="\/annonce-exemple"[^>]*>\s*Essayer l’enchère plafond sur un exemple/,
    );
    // Le dernier appel est l'inscription (compte gratuit), plus la page des offres.
    expect(html).toMatch(
      /href="\/login\?redirect=%2Fsales&amp;mode=investor&amp;reason=simulateur"[^>]*>\s*Créer mon compte gratuit/,
    );
    expect(html).not.toContain("Voir les offres");
  });

  it("replie l'introduction derrière « Ce qui est inclus » et garde le texte complet", () => {
    const html = renderToString(<Page />).replaceAll("<!-- -->", "");
    expect(html).toMatch(/<details[^>]*>\s*<summary[^>]*>Ce qui est inclus<\/summary>/);
    expect(html).toContain("les émoluments proportionnels de vente");
    expect(html).toContain("les droits de mutation");
  });

  it("propose d'être prévenu des ventes de son département, chargé à la demande", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/app/simulateur-frais-encheres/page.tsx", "utf8");
    expect(source).toContain('from "@/components/DepartmentAlertProposalLazy"');
    expect(source).toContain("<DepartmentAlertProposal");
  });

  it("relie les frais au plafond : le chemin inverse, de la valeur du bien au prix à ne pas dépasser", () => {
    const html = renderToString(<Page />)
      .replaceAll("<!-- -->", "")
      .replace(/\s+/g, " ");
    expect(html).toContain(
      "Vous connaissez maintenant les frais. Le plafond fait le chemin inverse sur une vraie vente : il part de la valeur estimée du bien et calcule, selon vos hypothèses, l’enchère à ne pas dépasser. Le compte gratuit ouvre ce calcul sur la première fiche que vous ouvrez une fois connecté, si la vente est concernée ;",
    );
    expect(html).not.toContain("Ce simulateur chiffre les frais, pas votre limite d’enchère.");
  });

  it("nomme, sur la page aussi, les seules ventes dont le calcul est ouvert", () => {
    vi.stubEnv("CEILING_FEE_REGIMES_OPEN", "tribunal");
    const html = renderToString(<Page />).replaceAll("<!-- -->", "");
    expect(html).toContain("toutes les ventes concernées : enchère plafond (ventes au tribunal).");
  });

  it("propose les trois calculs, le calcul direct étant celui du rendu serveur", () => {
    const html = renderToString(<Page />);
    expect(html).toContain("Que voulez-vous calculer ?");
    expect(html).toContain("Budget vers prix maximal");
    expect(html).toContain("Surenchère du dixième");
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

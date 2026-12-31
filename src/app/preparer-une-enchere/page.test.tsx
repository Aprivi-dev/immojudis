// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  PREPARATION_PATH,
  PREPARATION_STEPS,
  preparationStepArticles,
} from "@/lib/auction-preparation";
import Page, { metadata } from "./page";

afterEach(cleanup);

function steps() {
  return within(screen.getByRole("list", { name: "Les étapes de la préparation" }))
    .getAllByRole("listitem")
    .filter((item) => item.parentElement?.tagName === "OL");
}

/** Les espaces insécables de la mise en page ne comptent pas. */
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

describe("page Préparer une enchère", () => {
  it("présente les étapes dans l'ordre de la table", () => {
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Préparer une enchère, étape par étape",
    );
    expect(
      steps().map((step) => within(step).getByRole("heading", { level: 2 }).textContent),
    ).toEqual(PREPARATION_STEPS.map((step, index) => `${index + 1}. ${step.title}`));
  });

  it("relie chaque étape à ses outils puis à ses articles, et rien d'autre", () => {
    render(<Page />);
    const items = steps();
    PREPARATION_STEPS.forEach((step, index) => {
      const links = within(items[index]!)
        .getAllByRole("link")
        .map((link) => [plain(link.textContent), link.getAttribute("href")]);
      expect(links, step.id).toEqual([
        ...step.tools.map((tool) => [tool.label, tool.href]),
        ...preparationStepArticles(step.id).map((article) => [plain(article.title), article.href]),
      ]);
    });
  });

  it("replie les guides au-delà des premiers, en disant combien il en reste", () => {
    render(<Page />);
    const items = steps();
    PREPARATION_STEPS.forEach((step, index) => {
      const count = preparationStepArticles(step.id).length;
      const details = items[index]!.querySelector("details");
      if (count <= 3) return expect(details, step.id).toBeNull();
      expect(details?.open, step.id).toBe(false);
      expect(details?.querySelector("summary")?.textContent).toBe(
        `Voir les ${count - 2} autres guides`,
      );
      expect(details?.querySelectorAll("a")).toHaveLength(count - 2);
    });
  });

  it("renvoie au guide et au glossaire de référence", () => {
    render(<Page />);
    for (const [name, href] of [
      ["le guide des ventes judiciaires", "/ventes-immobilieres-judiciaires"],
      ["le glossaire", "/ressources/glossaire-encheres-immobilieres"],
    ]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(href);
    }
  });

  it("est un composant serveur, rendu en HTML complet sans JavaScript", () => {
    const source = readFileSync(path.join(__dirname, "page.tsx"), "utf8");
    expect(source).not.toMatch(/^["']use client["']/m);
    const html = renderToString(<Page />);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/<h2/g)).toHaveLength(PREPARATION_STEPS.length);
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain(`${PREPARATION_PATH}"`);
  });

  it("a un titre court, une description de 90 à 160 caractères et son adresse canonique", () => {
    expect(String(metadata.title).length + " - Immojudis".length).toBeLessThanOrEqual(60);
    const description = String(metadata.description);
    expect(description.length).toBeGreaterThanOrEqual(90);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(metadata.alternates?.canonical).toBe(PREPARATION_PATH);
  });

  it("reste informative dans tout son texte visible", () => {
    const { container } = render(<Page />);
    // Bloc par bloc : `textContent` du tout colle un titre au paragraphe qui le suit.
    const text = [...container.querySelectorAll("h1, h2, h3, p, a")]
      .map((element) => element.textContent)
      .join(" ")
      // Seule exception (relecture juridique du 09/12/2026) : le renvoi vers l'avocat.
      .replace(
        "pour une vente précise, seuls un avocat ou un notaire peuvent vous conseiller.",
        "",
      );
    expect(text).not.toMatch(/conseil|recommand|il faut|vous devez|gratuit/i);
    expect(text).not.toMatch(/garanti(?!e\b)/i);
  });
});

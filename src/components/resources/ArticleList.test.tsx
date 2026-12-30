// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ResourceSummary } from "@/lib/resource-articles";
import { ArticleList } from "./ArticleList";

afterEach(cleanup);

const article = {
  slug: "frais-encheres",
  href: "/ressources/frais-encheres",
  title: "Les frais d’une vente aux enchères",
  description: "Ce qui s’ajoute au prix d’adjudication.",
  category: "Frais",
  readingMinutes: 13,
  image: "/media/frais.webp",
} as unknown as ResourceSummary;

describe("ArticleList", () => {
  it("nomme le lien par son contenu : pas d'aria-labelledby réduit au titre", () => {
    render(<ArticleList articles={[article]} />);
    const link = screen.getByRole("link", { name: /Lire l’article/ });
    expect(link.getAttribute("href")).toBe(article.href);
    expect(link.hasAttribute("aria-labelledby")).toBe(false);
    expect(link.textContent).toContain("Les frais d’une vente aux enchères");
  });

  it("écrit la durée de lecture et la dessine, dix minutes par rangée", () => {
    const { container } = render(<ArticleList articles={[article]} />);
    expect(screen.getByText("13 min de lecture")).toBeTruthy();
    expect(container.querySelectorAll("svg")).toHaveLength(2);
  });
});

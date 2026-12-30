// @vitest-environment jsdom
import { keepPunctuation } from "@/lib/format/typography";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CHANGELOG_PAGE } from "@/lib/page-content";
import Page, { metadata } from "./page";

afterEach(cleanup);

describe("page « Nouveautés »", () => {
  it("a son adresse canonique, son titre et la description de son fichier", () => {
    expect(metadata.alternates?.canonical).toBe("/nouveautes");
    expect(metadata.title).toBe("Nouveautés");
    expect(metadata.description).toBe(CHANGELOG_PAGE.description);
    expect(metadata.openGraph).toMatchObject({ url: "/nouveautes" });
  });

  it("affiche le titre, la date de mise à jour et ne parle que de ce qui est en ligne", () => {
    const { container } = render(<Page />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Nouveautés");
    const updated = container.querySelector("main time");
    expect(updated?.getAttribute("dateTime")).toBe(CHANGELOG_PAGE.updatedAt);
    expect(updated?.parentElement?.textContent).toBe("Mis à jour le 28 décembre 2026");
    expect(container.textContent).toContain("Elle ne contient ni projet ni annonce");
  });

  it("liste chaque entrée, datée, de la plus récente à la plus ancienne", () => {
    const { container } = render(<Page />);
    const items = within(container.querySelector("main ol:not(nav ol)")!).getAllByRole("listitem");
    expect(items).toHaveLength(CHANGELOG_PAGE.entries!.length);
    items.forEach((item, index) => {
      const entry = CHANGELOG_PAGE.entries![index];
      expect(within(item).getByRole("heading", { level: 2 }).textContent).toBe(
        keepPunctuation(entry.title),
      );
      expect(item.querySelector("time")?.getAttribute("dateTime")).toBe(entry.date);
      expect(item.textContent).toContain(entry.text);
    });
    const dates = CHANGELOG_PAGE.entries!.map((entry) => entry.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(items[0].querySelector("time")?.textContent).toBe("28 décembre 2026");
    expect(
      within(container.querySelector("main ol:not(nav ol)")!)
        .getByRole("link", { name: "Observatoire des adjudications immobilières" })
        .getAttribute("href"),
    ).toBe("/observatoire-encheres-immobilieres");
  });

  it("ne met un lien que sur les entrées qui renvoient à une page", () => {
    const { container } = render(<Page />);
    const items = within(container.querySelector("main ol:not(nav ol)")!).getAllByRole("listitem");
    items.forEach((item, index) => {
      const entry = CHANGELOG_PAGE.entries![index];
      const links = within(item).queryAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        entry.href ? [entry.href] : [],
      );
    });
  });
});

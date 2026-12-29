// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TermsRoute from "@/app/conditions-generales/page";
import LegalRoute from "@/app/legal/page";
import PrivacyRoute from "@/app/privacy/page";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe.each([
  ["/privacy", PrivacyRoute],
  ["/legal", LegalRoute],
  ["/conditions-generales", TermsRoute],
])("page %s", (_path, Page) => {
  it("donne au sommaire les titres des parties, dans l'ordre du document", () => {
    const { container } = render(<Page />);
    const sections = [...container.querySelectorAll("section")];
    const links = [
      ...screen.getByRole("navigation", { name: "Sommaire" }).querySelectorAll<HTMLElement>("a"),
    ];
    expect(sections.length).toBeGreaterThan(0);
    expect(links.map((link) => normalized(link.textContent))).toEqual(
      sections.map((section) => normalized(section.querySelector("h2")?.textContent)),
    );
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      sections.map((section) => `#${section.id}`),
    );
  });
});

function normalized(text: string | null | undefined) {
  return text?.replace(/\u00a0/g, " ");
}

// Le flou d'arrière-plan des panneaux sur les sections très hautes des pages juridiques gèle le
// rendu de WebKit.
describe("feuille de style des textes juridiques", () => {
  it("retire le flou d'arrière-plan et le calque forcé des sections", () => {
    const css = readFileSync(resolve("src/components/reading/LegalDocument.module.css"), "utf8");
    const rule = /\.document section \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/(^|\s)backdrop-filter: none;/);
    expect(rule).toContain("-webkit-backdrop-filter: none;");
    expect(rule).toContain("transform: none;");
  });
});

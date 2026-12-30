// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Le formulaire (lecture de l'adresse, envoi) n'est pas l'objet de ces tests.
vi.mock("@/components/ContactForm", () => ({ ContactForm: () => null }));
vi.mock("@/components/ContactPrefilledForm", () => ({ ContactPrefilledForm: () => null }));

import Page from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("page Contact, carte « Exercer vos droits »", () => {
  it("renvoie la rétractation vers « Renoncer au contrat ici » et, à défaut, vers l'adresse de contact", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
    render(<Page />);
    const text = screen.getByTestId("contact-withdrawal");
    expect(text.textContent).toBe(
      "Pour vous rétracter d’un abonnement ou d’un achat, utilisez « Renoncer au contrat ici », après connexion. Vous ne pouvez pas vous connecter, ou votre contrat n’apparaît pas ? Envoyez votre rétractation par email à contact@immojudis.example, en indiquant vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date. Pour une demande sur vos données personnelles, utilisez Mes droits.",
    );
    expect(
      within(text).getByRole("link", { name: "Renoncer au contrat ici" }).getAttribute("href"),
    ).toBe("/renoncer-au-contrat");
    expect(within(text).getByRole("link", { name: "Mes droits" }).getAttribute("href")).toBe(
      "/mes-droits",
    );
    expect(
      within(text).getByRole("link", { name: "contact@immojudis.example" }).getAttribute("href"),
    ).toBe("mailto:contact@immojudis.example");
  });

  it("sans adresse de contact publiée, renvoie au formulaire de la page", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    render(<Page />);
    expect(screen.getByTestId("contact-withdrawal").textContent).toContain(
      "Vous ne pouvez pas vous connecter, ou votre contrat n’apparaît pas ? Envoyez votre rétractation par le formulaire de cette page, en indiquant vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec sa date.",
    );
  });

  it("n'a qu'un lien vers Mes droits hors du formulaire, et pas de bloc vide sans coordonnées", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_PHONE", "");
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Contact");
    expect(screen.getAllByRole("link", { name: "Mes droits" })).toHaveLength(1);
    expect(screen.queryByRole("region", { name: /Par email/ })).toBeNull();
  });
});

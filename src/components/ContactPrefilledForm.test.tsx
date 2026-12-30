// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: "" }));

vi.mock("next/navigation", async () => {
  const { useMemo } = await import("react");
  // Comme Next : le même objet tant que l'adresse ne change pas.
  return {
    useSearchParams: () => {
      const { query } = mocks;
      return useMemo(() => new URLSearchParams(query), [query]);
    },
  };
});
vi.mock("@/app/contact/actions", () => ({ sendContactMessage: vi.fn() }));

import { ContactPrefilledForm } from "./ContactPrefilledForm";
import { contactReportPath } from "@/lib/contact-message";

afterEach(cleanup);

const SALE = "4655881c-249d-4eab-beba-f2624d8a1af0";

describe("ContactPrefilledForm", () => {
  it("prérempli le sujet et le message d'un signalement depuis une fiche", () => {
    mocks.query = contactReportPath(SALE, "prix").split("?")[1];
    render(<ContactPrefilledForm />);
    expect((screen.getByLabelText("Sujet") as HTMLSelectElement).value).toBe("erreur");
    const message = (screen.getByLabelText("Message") as HTMLTextAreaElement).value;
    expect(message).toContain(`Vente concernée : ${SALE}`);
    expect(message).toContain("Rubrique : Mise à prix");
  });

  it("reste le formulaire habituel sans paramètre", () => {
    mocks.query = "";
    render(<ContactPrefilledForm />);
    expect((screen.getByLabelText("Sujet") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
  });

  describe("adresse connue après l'affichage du formulaire", () => {
    const subject = () => screen.getByLabelText("Sujet") as HTMLSelectElement;
    const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
    /** Affiche /contact, laisse la personne agir, puis passe à l'adresse d'un signalement. */
    function reportAfter(act: () => void) {
      mocks.query = "";
      const { rerender } = render(<ContactPrefilledForm key="contact" />);
      act();
      mocks.query = contactReportPath(SALE, "prix").split("?")[1];
      rerender(<ContactPrefilledForm key="contact" />);
    }

    it("remplit le sujet et le message encore vides", () => {
      reportAfter(() => {});
      expect(subject().value).toBe("erreur");
      expect(message().value).toContain(`Vente concernée : ${SALE}`);
    });

    it("garde un message déjà saisi", () => {
      reportAfter(() => fireEvent.change(message(), { target: { value: "Mon texte" } }));
      expect(message().value).toBe("Mon texte");
      expect(subject().value).toBe("erreur");
    });

    it("garde un sujet déjà choisi", () => {
      reportAfter(() => fireEvent.change(subject(), { target: { value: "professionnel" } }));
      expect(subject().value).toBe("professionnel");
      expect(message().value).toContain(`Vente concernée : ${SALE}`);
    });
  });
});

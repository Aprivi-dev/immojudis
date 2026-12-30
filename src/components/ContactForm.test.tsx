// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/contact/actions", () => ({ sendContactMessage: vi.fn() }));

import { ContactForm } from "./ContactForm";
import type { ContactState } from "@/lib/contact-message";

afterEach(cleanup);

describe("ContactForm", () => {
  it("propose nom, email, sujet et message avec des libellés visibles", () => {
    render(<ContactForm action={vi.fn()} />);
    for (const label of ["Nom", "Adresse email", "Sujet", "Message"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Envoyer le message" })).toBeTruthy();
  });

  it("informe sur le traitement des données avec les liens vers la politique et Mes droits", () => {
    render(<ContactForm action={vi.fn()} />);
    const notice = screen.getByText(/pour répondre à votre demande/);
    expect(notice.textContent).toContain("Immojudis");
    expect(notice.textContent).toContain(
      "conservés dans la boîte de réception de l’éditeur, 12 mois après le dernier échange, puis supprimés ; en cas de litige ou de réclamation, le temps de la procédure puis, en archive à accès restreint, 5 ans au plus",
    );
    expect(
      screen.getByRole("link", { name: "politique de confidentialité" }).getAttribute("href"),
    ).toBe("/privacy");
    expect(screen.getByRole("link", { name: "Mes droits" }).getAttribute("href")).toBe(
      "/mes-droits",
    );
  });

  it("propose d'écrire à l'adresse de contact, sans compte, à côté de Mes droits", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
    render(<ContactForm action={vi.fn()} />);
    const notice = screen.getByText(/pour répondre à votre demande/);
    expect(notice.textContent).toContain(
      "Mes droits. Sans compte, écrivez à contact@immojudis.example",
    );
    expect(
      screen.getByRole("link", { name: "contact@immojudis.example" }).getAttribute("href"),
    ).toBe("mailto:contact@immojudis.example");
    vi.unstubAllEnvs();
  });

  it("n'invente pas d'adresse quand le contact légal n'est pas renseigné", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    render(<ContactForm action={vi.fn()} />);
    expect(screen.queryByText(/Sans compte, écrivez à/)).toBeNull();
    vi.unstubAllEnvs();
  });

  it("affiche l'erreur sous le champ concerné", async () => {
    const action = vi.fn(
      async (): Promise<ContactState> => ({
        status: "error",
        message: "Vérifiez les champs signalés.",
        fieldErrors: { email: "Cette adresse email n’est pas valide." },
        values: { name: "Claire" },
      }),
    );
    render(<ContactForm action={action} />);
    fireEvent.submit(screen.getByRole("form", { name: "Formulaire de contact" }));
    expect(await screen.findByText("Cette adresse email n’est pas valide.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Vérifiez les champs signalés.");
    expect(screen.getByLabelText("Adresse email").getAttribute("aria-invalid")).toBe("true");
  });

  it("dit que tous les champs sont obligatoires", () => {
    render(<ContactForm action={vi.fn()} />);
    expect(screen.getByText("Tous les champs sont obligatoires.")).toBeTruthy();
    for (const label of ["Nom", "Adresse email", "Sujet", "Message"]) {
      expect((screen.getByLabelText(label) as HTMLInputElement).required, label).toBe(true);
    }
  });

  it("place le focus sur le premier champ à corriger, à chaque envoi refusé", async () => {
    const action = vi
      .fn<() => Promise<ContactState>>()
      .mockResolvedValueOnce({
        status: "error",
        fieldErrors: { message: "Écrivez votre message.", email: "Adresse non valide." },
      })
      .mockResolvedValue({ status: "error", fieldErrors: { message: "Écrivez votre message." } });
    render(<ContactForm action={action} />);
    const form = screen.getByRole("form", { name: "Formulaire de contact" });

    fireEvent.submit(form);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Adresse email")),
    );
    fireEvent.submit(form);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Message")));
  });

  it("garde le sujet choisi après un envoi refusé, même sur un formulaire prérempli", async () => {
    const action = vi.fn(
      async (): Promise<ContactState> => ({
        status: "error",
        message: "Vérifiez les champs signalés.",
        values: { subject: "professionnel", message: "Mon texte" },
      }),
    );
    render(<ContactForm action={action} prefill={{ subject: "erreur", message: "Départ" }} />);
    const subject = screen.getByLabelText("Sujet") as HTMLSelectElement;
    fireEvent.change(subject, { target: { value: "professionnel" } });
    fireEvent.submit(screen.getByRole("form", { name: "Formulaire de contact" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(subject.value).toBe("professionnel"));
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("Mon texte");
  });

  it("confirme l'envoi", async () => {
    const action = vi.fn(
      async (): Promise<ContactState> => ({ status: "sent", message: "Merci, c’est envoyé." }),
    );
    render(<ContactForm action={action} />);
    fireEvent.submit(screen.getByRole("form", { name: "Formulaire de contact" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Message envoyé"));
  });

  it("annonce le délai de réponse", () => {
    render(<ContactForm action={vi.fn()} />);
    expect(screen.getByText(/Nous répondons par email, sous 5 jours ouvrés\./)).toBeTruthy();
  });

  it("affiche toujours une issue quand l'envoi échoue : l'adresse de secours, ou de quoi réessayer", async () => {
    const failed = vi.fn(
      async (): Promise<ContactState> => ({
        status: "error",
        message: "Votre message n’a pas pu être envoyé.",
        delivery: "failed",
      }),
    );
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
    const first = render(<ContactForm action={failed} />);
    fireEvent.submit(screen.getByRole("form", { name: "Formulaire de contact" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("contact@immojudis.example");
    expect(alert.querySelector("a")?.getAttribute("href")).toBe("mailto:contact@immojudis.example");
    first.unmount();

    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    render(<ContactForm action={failed} />);
    fireEvent.submit(screen.getByRole("form", { name: "Formulaire de contact" }));
    expect((await screen.findByRole("alert")).textContent).toContain("réessayez un peu plus tard");
    vi.unstubAllEnvs();
  });
});

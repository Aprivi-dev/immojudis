// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdminLawyerReferralLawyerOption,
  AdminLawyerReferralSummary,
} from "@/lib/admin-lawyer-referrals";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/client-api", () => ({
  fetchAdminLawyerReferralRequests: mocks.list,
  updateAdminLawyerReferralRequest: mocks.update,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.success, error: mocks.error } }));

import { AdminLawyerReferralRequestsPanel } from "./AdminLawyerReferralRequestsPanel";

const LAWYER = {
  id: "22222222-2222-4222-8222-222222222222",
  displayName: "Me Référencé",
  firmName: null,
  barAssociation: "PARIS",
  barKey: "paris",
  city: null,
  department: null,
};
const OTHER_LAWYER = { ...LAWYER, id: "33333333-3333-4333-8333-333333333333", displayName: "Me B" };

type Delivery = NonNullable<AdminLawyerReferralSummary["emailDelivery"]>;
const delivery = (status: Delivery["status"], detail: string | null = null): Delivery => ({
  status,
  lawyer_id: LAWYER.id,
  provider: "resend",
  recipient: "avocat@example.test",
  messageId: null,
  detail,
  attemptedAt: "2026-07-06T10:00:00.000Z",
});

function referral(overrides: Partial<AdminLawyerReferralSummary> = {}): AdminLawyerReferralSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "new",
    matchingStatus: "matched",
    requestedLawyerId: LAWYER.id,
    requestedLawyer: LAWYER,
    requesterEmail: "acheteur@example.test",
    requesterId: "44444444-4444-4444-8444-444444444444",
    saleId: null,
    sale: {
      id: null,
      title: "Appartement",
      city: null,
      department: null,
      tribunal: null,
      tribunalCode: null,
      barAssociation: "Paris",
      barKey: "paris",
      saleDate: null,
      startingPriceEur: null,
    },
    preferredContactMethod: "email",
    phone: null,
    message: null,
    financingReady: null,
    maxBidEur: null,
    adminNotes: null,
    emailDelivery: null,
    previousDeliveries: [],
    assignedAt: null,
    sentAt: null,
    respondedAt: null,
    createdAt: "2026-07-06T08:00:00.000Z",
    updatedAt: "2026-07-06T08:00:00.000Z",
    ...overrides,
  };
}

const sentReferral = (status: Delivery["status"], detail: string | null = null) =>
  referral({
    status: "sent_to_lawyer",
    sentAt: "2026-07-06T10:00:00.000Z",
    emailDelivery: delivery(status, detail),
  });

let client: QueryClient;
/** « Actualiser » de l'en-tête de la vue : relit les listes affichées. */
const refreshView = () => act(() => client.refetchQueries({ type: "active" }));

async function open(
  request: AdminLawyerReferralSummary,
  lawyers: AdminLawyerReferralLawyerOption[] = [LAWYER, OTHER_LAWYER],
) {
  mocks.list.mockResolvedValue({ requests: [request], lawyers });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminLawyerReferralRequestsPanel />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Appartement" });
}

const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("AdminLawyerReferralRequestsPanel", () => {
  it.each([
    ["matched", "Avocat proposé"],
    ["manual_review", "Avocat à choisir"],
    ["unmatched", "Aucun avocat proposé"],
  ] as const)("écrit l'état de l'attribution %s en français", async (matchingStatus, label) => {
    await open(referral({ matchingStatus }));
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText(matchingStatus)).toBeNull();
  });

  it("nomme les avocats à qui la demande a été transmise auparavant", async () => {
    await open(
      referral({
        previousDeliveries: [
          { lawyerName: "Me Précédent", status: "sent", sentAt: "2026-06-02T08:00:00.000Z" },
          { lawyerName: null, status: "sent", sentAt: "2026-06-03T08:00:00.000Z" },
          { lawyerName: "Me Incertain", status: "pending", sentAt: "2026-06-04T08:00:00.000Z" },
        ],
      }),
    );
    expect(screen.getByText(/^Transmise auparavant à Me Précédent le .*2026/)).toBeTruthy();
    expect(
      screen.getByText(/^Transmise auparavant à un avocat dont la fiche n'existe plus le /),
    ).toBeTruthy();
    expect(screen.getByText(/^Envoi à confirmer à Me Incertain le .*2026/)).toBeTruthy();
  });

  it("dit que la note reste interne", async () => {
    await open(referral({ adminNotes: "À rappeler" }));
    expect(
      (
        screen.getByRole("textbox", {
          name: "Note interne (non transmise à l'avocat)",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("À rappeler");
  });

  it("nomme le bouton d'après son effet : « Envoyer à l'avocat » seulement si un email part", async () => {
    await open(referral());
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeTruthy();
    choose("Statut", "sent_to_lawyer");
    expect(screen.getByRole("button", { name: "Envoyer à l'avocat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull();
    choose("Statut", "closed");
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeTruthy();
  });

  it("après un envoi réussi, seule une autre assignation renvoie un email", async () => {
    await open(sentReferral("sent"));
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    choose("Avocat référencé", OTHER_LAWYER.id);
    expect(screen.getByRole("button", { name: "Envoyer à l'avocat" })).toBeTruthy();
  });

  it.each([
    ["failed", "timeout", "L'envoi de l'email à l'avocat a échoué."],
    ["pending", "timeout", "L'envoi de l'email à l'avocat n'est pas confirmé."],
    ["skipped", "Adresse absente.", "L'email à l'avocat n'a pas été envoyé."],
  ] as const)(
    "montre un envoi %s en erreur, sans date d'envoi, et permet de recommencer",
    async (status, detail, text) => {
      await open(sentReferral(status, detail));

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(text);
      expect(alert.textContent).toContain(`Motif : ${detail}`);
      expect(alert.className).toContain("text-danger");
      expect(screen.getByText("Email non confirmé").className).toContain("text-danger");
      // Aucune date de transmission tant que l'envoi n'est pas confirmé.
      expect(document.body.textContent).not.toContain("Transmise :");

      mocks.update.mockResolvedValue({
        request: sentReferral("sent"),
        emailDelivery: delivery("sent"),
      });
      fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));
      await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Email envoyé à l'avocat."));
      expect(mocks.update.mock.calls[0][0]).toMatchObject({ data: { status: "sent_to_lawyer" } });
    },
  );

  it("n'annonce pas un succès quand l'email n'est pas parti", async () => {
    await open(referral({ status: "sent_to_lawyer" }));
    mocks.update.mockResolvedValue({
      request: sentReferral("failed", "timeout"),
      emailDelivery: delivery("failed", "timeout"),
    });
    fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        "Demande enregistrée, mais l'envoi de l'email à l'avocat n'est pas confirmé.",
      ),
    );
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("confirme une simple sauvegarde, même après un ancien échec d'envoi", async () => {
    await open(sentReferral("failed", "timeout"));
    choose("Statut", "closed");
    mocks.update.mockResolvedValue({
      request: { ...sentReferral("failed"), status: "closed" },
      emailDelivery: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Demande avocat mise à jour."));
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("dit « envoyé » d'après la réponse du serveur, pas d'après le bouton", async () => {
    await open(referral());
    choose("Statut", "sent_to_lawyer");
    // Un autre envoi avait déjà abouti : cette modification n'en a pas fait.
    mocks.update.mockResolvedValue({ request: sentReferral("sent"), emailDelivery: null });
    fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Demande avocat mise à jour."));
  });

  it("relit la liste après une erreur : le statut a pu être enregistré", async () => {
    await open(referral());
    choose("Statut", "sent_to_lawyer");
    mocks.update.mockRejectedValue(new Error("Mise en relation non modifiée"));
    mocks.list.mockResolvedValue({ requests: [sentReferral("pending")], lawyers: [LAWYER] });
    fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));
    expect((await screen.findByRole("alert")).textContent).toContain("n'est pas confirmé");
    expect(mocks.error).toHaveBeenCalled();
  });

  describe("barreau de l'avocat choisi", () => {
    const LYON = { ...OTHER_LAWYER, barAssociation: "LYON", barKey: "lyon" };
    const UNKNOWN = { ...OTHER_LAWYER, barAssociation: null, barKey: null };
    const warning = () => screen.queryByRole("status")?.textContent;

    it.each([
      ["différent", LYON, /inscrit au barreau de LYON.*celui du tribunal de la vente \(Paris\)/],
      ["inconnu", UNKNOWN, /barreau de cet avocat n'est pas renseigné ou pas reconnu/],
    ])("avertit d'un barreau %s sans bloquer le choix", async (_label, lawyer, text) => {
      await open(referral({ requestedLawyerId: null, requestedLawyer: null }), [LAWYER, lawyer]);
      expect(warning()).toBeUndefined();
      choose("Avocat référencé", lawyer.id);
      expect(warning()).toMatch(text);

      choose("Statut", "sent_to_lawyer");
      mocks.update.mockResolvedValue({
        request: sentReferral("sent"),
        emailDelivery: delivery("sent"),
      });
      fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));
      await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
      expect(mocks.update.mock.calls[0][0].data.requestedLawyerId).toBe(lawyer.id);
    });

    it("ne dit rien quand l'avocat est du barreau du tribunal", async () => {
      await open(referral({ requestedLawyerId: null, requestedLawyer: null }));
      choose("Avocat référencé", LAWYER.id);
      expect(warning()).toBeUndefined();
    });

    it("le dit quand le barreau du tribunal de la vente n'est pas connu", async () => {
      const { sale } = referral();
      await open(referral({ sale: { ...sale, barAssociation: null, barKey: null } }));
      expect(warning()).toMatch(/barreau du tribunal de cette vente n'est pas connu/);
    });

    it("vaut aussi pour l'avocat déjà assigné, sorti de la liste", async () => {
      await open(referral({ requestedLawyerId: LYON.id, requestedLawyer: LYON }), [LAWYER]);
      expect(warning()).toMatch(/barreau de LYON/);
    });

    it("se tait sur une demande close, sauf si l'avocat choisi change", async () => {
      await open(
        referral({ status: "closed", requestedLawyerId: LYON.id, requestedLawyer: LYON }),
        [LAWYER, LYON, { ...LYON, id: "55555555-5555-4555-8555-555555555555" }],
      );
      expect(warning()).toBeUndefined();
      choose("Avocat référencé", "55555555-5555-4555-8555-555555555555");
      expect(warning()).toMatch(/barreau de LYON/);
      choose("Avocat référencé", LYON.id);
      expect(warning()).toBeUndefined();
    });
  });

  describe("quand la demande change pendant la saisie", () => {
    const CHANGED = /^Cette demande a été modifiée entre-temps/;
    const noteField = () =>
      screen.getByRole("textbox", { name: /^Note interne/ }) as HTMLTextAreaElement;
    const cancelled = referral({
      status: "cancelled",
      adminNotes: "Ne pas transmettre",
      updatedAt: "2026-07-06T09:00:00.123456+00:00",
    });

    it("après un refus, repart de la version à jour et montre la note non enregistrée", async () => {
      await open(referral());
      choose("Statut", "sent_to_lawyer");
      fireEvent.change(noteField(), { target: { value: "Dossier complet" } });
      mocks.update.mockRejectedValue(new Error("Cette demande a été modifiée entre-temps."));
      mocks.list.mockResolvedValue({ requests: [cancelled], lawyers: [LAWYER] });
      fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));

      expect((await screen.findByText(CHANGED)).textContent).toContain("version à jour");
      expect(mocks.update.mock.calls[0][0].data.updatedAt).toBe(referral().updatedAt);
      expect(screen.getByText("Votre note non enregistrée : Dossier complet")).toBeTruthy();
      expect(noteField().value).toBe("Ne pas transmettre");

      // Un second clic part de la version à jour : il n'envoie plus l'email.
      await waitFor(() =>
        expect(
          (screen.getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
      expect(mocks.update.mock.calls[1][0].data).toEqual({
        id: cancelled.id,
        updatedAt: cancelled.updatedAt,
        status: "cancelled",
        requestedLawyerId: LAWYER.id,
        adminNotes: "Ne pas transmettre",
      });
    });

    it("garde la note non enregistrée d'une version à l'autre et après un échec, jusqu'à un enregistrement réussi", async () => {
      const lostNote = () => screen.queryByText("Votre note non enregistrée : Dossier complet");
      const saveButton = () =>
        screen.getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement;
      await open(referral());
      fireEvent.change(noteField(), { target: { value: "Dossier complet" } });
      mocks.list.mockResolvedValue({ requests: [cancelled], lawyers: [LAWYER] });
      await refreshView();
      await waitFor(() => expect(lostNote()).toBeTruthy());

      // Une seconde version écarte un autre choix, sans nouvelle note.
      choose("Statut", "closed");
      const third = {
        ...cancelled,
        adminNotes: "Troisième version",
        updatedAt: "2026-07-06T09:30:00.123456+00:00",
      };
      mocks.list.mockResolvedValue({ requests: [third], lawyers: [LAWYER] });
      await refreshView();
      await waitFor(() => expect(noteField().value).toBe("Troisième version"));
      expect(lostNote()).toBeTruthy();

      mocks.update.mockRejectedValueOnce(new Error("réseau"));
      fireEvent.click(saveButton());
      await waitFor(() => expect(mocks.error).toHaveBeenCalled());
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      expect(lostNote()).toBeTruthy();

      const saved = { ...third, updatedAt: "2026-07-06T09:45:00.123456+00:00" };
      mocks.update.mockResolvedValue({ request: saved, emailDelivery: null });
      mocks.list.mockResolvedValue({ requests: [saved], lawyers: [LAWYER] });
      fireEvent.click(saveButton());
      await waitFor(() => expect(lostNote()).toBeNull());
      expect(screen.queryByText(CHANGED)).toBeNull();
    });

    it("bloque la saisie de la demande pendant son enregistrement", async () => {
      await open(referral());
      let finish = (_: unknown) => {};
      mocks.update.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      expect(noteField().matches(":disabled")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(noteField().matches(":disabled")).toBe(true));
      finish({ request: referral(), emailDelivery: null });
      await waitFor(() => expect(noteField().matches(":disabled")).toBe(false));
    });

    it("une simple relecture de la liste ne garde pas non plus les anciens choix", async () => {
      await open(referral());
      choose("Statut", "sent_to_lawyer");
      mocks.list.mockResolvedValue({ requests: [cancelled], lawyers: [LAWYER] });
      await refreshView();
      expect(await screen.findByText(CHANGED)).toBeTruthy();
      expect(screen.queryByText(/^Votre note non enregistrée/)).toBeNull();
      expect(screen.getByRole("button", { name: "Enregistrer" })).toBeTruthy();
    });

    it("sans saisie en cours, la version à jour s'affiche sans avertissement", async () => {
      await open(referral());
      mocks.list.mockResolvedValue({ requests: [cancelled], lawyers: [LAWYER] });
      await refreshView();
      await waitFor(() => expect(noteField().value).toBe("Ne pas transmettre"));
      expect(screen.queryByText(CHANGED)).toBeNull();
    });

    it("une personne seule recommence avec la version enregistrée, même si la liste ne se relit pas", async () => {
      await open(referral());
      choose("Statut", "sent_to_lawyer");
      fireEvent.change(noteField(), { target: { value: "Dossier complet " } });
      const saved = {
        ...sentReferral("failed", "timeout"),
        adminNotes: "Dossier complet",
        updatedAt: "2026-07-06T10:00:00.654321+00:00",
      };
      mocks.update.mockResolvedValue({ request: saved, emailDelivery: saved.emailDelivery });
      mocks.list.mockRejectedValue(new Error("liste indisponible"));
      fireEvent.click(screen.getByRole("button", { name: "Envoyer à l'avocat" }));

      await screen.findByText("Email non confirmé");
      expect(screen.queryByText(CHANGED)).toBeNull();
      const retry = screen.getByRole("button", { name: "Envoyer à l'avocat" });
      await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(retry);
      await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
      expect(mocks.update.mock.calls[1][0].data.updatedAt).toBe(saved.updatedAt);
    });
  });

  it("ne dit pas qu'il n'y a aucune demande quand la lecture échoue", async () => {
    mocks.list.mockRejectedValue(new Error("Lecture impossible"));
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AdminLawyerReferralRequestsPanel />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("Lecture impossible");
    expect(screen.queryByText(/Aucune demande de mise en relation/)).toBeNull();
    expect(screen.queryByText(/demande ouverte/)).toBeNull();
  });

  it.each([
    ["failed", "échec"],
    ["skipped", "non envoyé"],
    ["pending", "à confirmer"],
  ] as const)(
    "ne date aucune transmission quand l'email n'est pas parti (%s), même une fois la demande close",
    async (delivered, label) => {
      await open({ ...sentReferral(delivered), status: "closed" });
      expect(document.body.textContent).toContain(`Email avocat : ${label}`);
      expect(document.body.textContent).not.toContain("Transmise :");
    },
  );

  it("garde la date de transmission d'une demande close dont l'email est parti", async () => {
    await open({ ...sentReferral("sent"), status: "closed" });
    expect(document.body.textContent).toContain("Transmise : ");
  });

  it("garde l'affichage d'une demande antérieure aux traces d'envoi", async () => {
    await open(referral({ status: "sent_to_lawyer", sentAt: "2026-07-06T10:00:00.000Z" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeTruthy();
    expect(document.body.textContent).toContain("Transmise : ");
  });
});

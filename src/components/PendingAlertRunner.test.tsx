// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { user: null as { id: string } | null, loading: false },
  create: vi.fn(),
  ready: true,
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/use-create-alert", () => ({
  useCreateAlert: () => ({ createAlertFromSearch: mocks.create, ready: mocks.ready }),
}));

import { PendingAlertRunner } from "./PendingAlertRunner";
import { SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/save-search";
import { PENDING_ALERT_STORAGE_KEY, peekPendingAlert, savePendingAlert } from "@/lib/pending-alert";

const TEXT_VERSION = SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS.weekly.version;

beforeEach(() => {
  window.localStorage.clear();
  mocks.auth = { user: null, loading: false };
  mocks.ready = true;
  mocks.create.mockResolvedValue({ status: "created", emailConsent: false });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PendingAlertRunner", () => {
  it("ne fait rien tant que la personne n'est pas connectée, et garde la demande", async () => {
    savePendingAlert({ department: "33" }, { emailRecap: TEXT_VERSION });
    render(<PendingAlertRunner />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(peekPendingAlert()).not.toBeNull();
  });

  it("crée l'alerte demandée avant l'inscription dès la connexion, une seule fois", async () => {
    savePendingAlert({ department: "33", maxPrice: 150000 }, { emailRecap: TEXT_VERSION });
    mocks.auth = { user: { id: "user-1" }, loading: false };
    const { rerender } = render(<PendingAlertRunner />);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ department: "33", maxPrice: 150000 }),
      { emailRecap: TEXT_VERSION },
    );
    expect(peekPendingAlert()).toBeNull();
    rerender(<PendingAlertRunner />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("crée l'alerte sans email quand la version du texte accepté n'est pas connue", async () => {
    // Une trace d'avant les versions (`true`) ou une version retirée depuis ne dit pas quel texte
    // a été accepté.
    for (const emailRecap of [true, "2026-12-15.99"]) {
      window.localStorage.setItem(
        PENDING_ALERT_STORAGE_KEY,
        JSON.stringify({
          savedAt: Date.now(),
          search: { department: "33" },
          options: { emailRecap },
        }),
      );
      mocks.auth = { user: { id: "user-1" }, loading: false };
      render(<PendingAlertRunner />);
      await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
      expect(mocks.create.mock.calls[0][1]).toEqual({});
      cleanup();
      mocks.create.mockClear();
    }
  });

  it("crée aussi une seconde demande faite après une déconnexion, sans recharger la page", async () => {
    savePendingAlert({ department: "33" });
    mocks.auth = { user: { id: "user-1" }, loading: false };
    const { rerender } = render(<PendingAlertRunner />);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    mocks.auth = { user: null, loading: false };
    rerender(<PendingAlertRunner />);
    savePendingAlert({ department: "64" });
    mocks.auth = { user: { id: "user-1" }, loading: false };
    rerender(<PendingAlertRunner />);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    expect(mocks.create.mock.calls[1][0]).toEqual(expect.objectContaining({ department: "64" }));
  });

  it("attend que les droits du compte soient lus avant de créer", async () => {
    savePendingAlert({ department: "33" });
    mocks.auth = { user: { id: "user-1" }, loading: false };
    mocks.ready = false;
    const { rerender } = render(<PendingAlertRunner />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(peekPendingAlert()).not.toBeNull();
    mocks.ready = true;
    rerender(<PendingAlertRunner />);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  });

  it("ne charge rien pour une personne connectée sans demande en attente", async () => {
    mocks.auth = { user: { id: "user-1" }, loading: false };
    render(<PendingAlertRunner />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LawyerQuestion } from "@/lib/lawyer-questions-text";
import { LawyerQuestions } from "./LawyerQuestions";
import { revealAnchor } from "./sale-detail-anchors";

vi.mock("@/integrations/supabase/lazy", () => ({
  hasSupabaseAuthHint: () => true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
  }),
}));

const SALE_ID = "11111111-1111-4111-8111-111111111111";

function question(overrides: Partial<LawyerQuestion> = {}): LawyerQuestion {
  return {
    key: "documents",
    label: "Pièces du dossier",
    question: "Pourriez-vous me transmettre le cahier des conditions de vente ?",
    reason: "Pièces absentes : le cahier des conditions de vente.",
    blocking: true,
    ...overrides,
  };
}

function renderQuestions() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LawyerQuestions saleId={SALE_ID} access="analysis" userKey="user-1" />
    </QueryClientProvider>,
  );
}

function answer(questions: LawyerQuestion[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => Response.json({ questions })),
  );
}

afterEach(() => {
  // Un geste du lecteur libère l'ancre laissée en attente (`revealAnchor`) par un test.
  fireEvent.pointerDown(window);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LawyerQuestions (Mes questions pour l'avocat)", () => {
  it("liste les questions calculées par le serveur, sans rien envoyer", async () => {
    answer([
      question(),
      question({ key: "occupancy", label: "Occupation", question: "Le bien est-il libre ?" }),
    ]);
    renderQuestions();

    expect(
      await screen.findByRole("heading", { name: "Mes questions pour l’avocat" }),
    ).toBeTruthy();
    // Repliée, la liste dit sur sa ligne combien de questions elle contient.
    expect(document.querySelector("#questions-avocat > summary")?.textContent).toContain(
      "2 questions à poser avant d’enchérir",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getAllByText(/^Dans la fiche : /)).toHaveLength(2);
    expect(screen.getByText(/Rien n’est envoyé/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      `/api/sales/${SALE_ID}/lawyer-questions`,
      expect.objectContaining({
        headers: { Authorization: "Bearer t" },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("copie la liste numérotée et le dit dans une région vivante", async () => {
    answer([question()]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderQuestions();

    fireEvent.click(await screen.findByRole("button", { name: "Copier la liste" }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Liste copiée."));
    expect(writeText).toHaveBeenCalledWith(
      `Mes questions pour l’avocat\n\n1. ${question().question}`,
    );
  });

  it("dit que la copie a échoué quand le navigateur la refuse", async () => {
    answer([question()]);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("refusé")) },
      configurable: true,
    });
    renderQuestions();

    fireEvent.click(await screen.findByRole("button", { name: "Copier la liste" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Copie impossible/));
  });

  it("imprime la liste seule : le reste de la page est masqué à l'impression", async () => {
    answer([question()]);
    // Le bouton désigne la liste le temps de l'impression (`print-list.ts`).
    const print = vi.spyOn(window, "print").mockImplementation(() => {
      expect(document.documentElement.dataset.printList).toBe("questions-avocat");
    });
    const { container } = renderQuestions();

    fireEvent.click(await screen.findByRole("button", { name: "Imprimer" }));

    expect(print).toHaveBeenCalledOnce();
    expect(container.querySelector("details")?.id).toBe("questions-avocat");
    const style = container.querySelector("style")?.textContent ?? "";
    expect(style).toContain("@media print");
    expect(style).toContain(":not(:has(#questions-avocat))");
    expect(style).toContain('html[data-print-list="questions-avocat"]');
    window.dispatchEvent(new Event("afterprint"));
    expect(document.documentElement.dataset.printList).toBeUndefined();
    expect(screen.getByRole("button", { name: "Imprimer" }).parentElement?.className).toContain(
      "print:hidden",
    );
  });

  it("démontée pendant l'impression, la liste retire sa désignation", async () => {
    answer([question()]);
    vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { unmount } = renderQuestions();

    fireEvent.click(await screen.findByRole("button", { name: "Imprimer" }));
    expect(document.documentElement.dataset.printList).toBe("questions-avocat");
    unmount();
    expect(document.documentElement.dataset.printList).toBeUndefined();
  });

  it("ne rassure pas quand aucune question n'est détectée, et n'affiche pas de boutons", async () => {
    answer([]);
    renderQuestions();

    expect(
      await screen.findByText(
        "Aucune question détectée automatiquement. Relisez tout de même le cahier des conditions de vente avec votre avocat.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/aucun point ouvert|fiche est complète/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copier la liste" })).toBeNull();
  });

  it("n'affiche rien quand la lecture est refusée ou échoue", async () => {
    const refusal = vi
      .fn()
      .mockImplementation(async () => Response.json({ error: "Réservé" }, { status: 403 }));
    vi.stubGlobal("fetch", refusal);
    const { container } = renderQuestions();

    await waitFor(() => expect(refusal).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
  });

  it("la liste reçue au-dessus des conditions de la vente ramène à #participation", async () => {
    answer([question()]);
    window.history.replaceState(null, "", `/sales/${SALE_ID}#participation`);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LawyerQuestions saleId={SALE_ID} access="analysis" userKey="user-1" />
        <div id="participation" />
      </QueryClientProvider>,
    );
    const conditions = document.getElementById("participation")!;
    const scrollIntoView = vi.fn();
    conditions.scrollIntoView = scrollIntoView;
    // Sa place dans la page suit la liste affichée au-dessus d'elle (jsdom ne met rien en page).
    conditions.getBoundingClientRect = () =>
      ({ top: document.getElementById("questions-avocat") ? 900 : 400 }) as DOMRect;
    revealAnchor("participation", "summary");
    scrollIntoView.mockClear();

    await screen.findByRole("heading", { name: "Mes questions pour l’avocat" });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    window.history.replaceState(null, "", "/");
  });
});

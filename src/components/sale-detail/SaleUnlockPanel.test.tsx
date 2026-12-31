// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offersPathFromSale } from "@/lib/navigation";
import type { SaleUnlockResult, SaleUnlockStatus } from "@/lib/sale-unlocks";

const mocks = vi.hoisted(() => {
  class SaleUnlockQuotaReachedError extends Error {
    readonly status: unknown;
    constructor(status: unknown) {
      super("quota");
      this.status = status;
    }
  }
  return {
    unlock: vi.fn(),
    checkoutOpen: vi.fn(),
    // Offre d'achat à l'unité lue (`null` : achat fermé, l'écran d'avant le lot 3).
    purchase: null as { label: string; amountCents: number } | null,
    analysisLabel: "59 € TTC / mois",
    firstMonthDeductionCents: 0,
    startCheckout: vi.fn(),
    track: vi.fn(),
    SaleUnlockQuotaReachedError,
  };
});
vi.mock("@/lib/client-api", () => ({
  unlockSaleRequest: mocks.unlock,
  SaleUnlockQuotaReachedError: mocks.SaleUnlockQuotaReachedError,
}));

vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

vi.mock("@/lib/client-sale-unlock-checkout", () => ({
  startSaleUnlockCheckout: mocks.startCheckout,
}));

// The opening request has its own tests (BillingActions): here only its presence matters.
vi.mock("@/components/OfferOpeningRequest", () => ({
  OfferOpeningRequest: () => <button type="button">Me prévenir de l’ouverture</button>,
}));

import type { SaleUnlockPurchaseOfferState } from "@/hooks/use-sale-unlock-purchase-offer";
import type { SaleSheetContents } from "@/lib/sale-sheet-contents";
import { SaleUnlockPanel as SaleUnlockPanelWithOffer } from "./SaleUnlockPanel";
import { focusUnlockPanel } from "./UnlockCallToAction";

/**
 * The offer as the page reads it, once, for both the subscription and the purchase of a single sale
 * (`SimplifiedSaleDetailView` hands it to the card). Read at each render, like the page does.
 */
function currentOffer(): SaleUnlockPurchaseOfferState {
  const open = mocks.checkoutOpen();
  if (open === null) return { status: "loading" };
  if (open === "error") return { status: "error" };
  const cents = Number.parseInt(mocks.analysisLabel, 10) * 100;
  return {
    status: "ready",
    analysisOpen: open,
    analysisLabel: mocks.analysisLabel,
    analysisCents: Number.isFinite(cents) ? cents : null,
    purchase: mocks.purchase,
    firstMonthDeductionCents: mocks.firstMonthDeductionCents,
  };
}

type PanelProps = Parameters<typeof SaleUnlockPanelWithOffer>[0];

function SaleUnlockPanel({
  onStatusStale = () => {},
  ...props
}: Omit<PanelProps, "offer" | "onStatusStale"> & Partial<Pick<PanelProps, "onStatusStale">>) {
  return (
    <SaleUnlockPanelWithOffer {...props} onStatusStale={onStatusStale} offer={currentOffer()} />
  );
}

const saleId = "11111111-1111-4111-8111-111111111111";
const status = (overrides: Partial<SaleUnlockStatus> = {}): SaleUnlockStatus => ({
  saleId,
  unlocked: false,
  unlockable: true,
  analysisAccess: false,
  limit: 1,
  used: 0,
  remaining: 1,
  ...overrides,
});
const sparseContents: SaleSheetContents = {
  surface: "missing",
  occupancy: "missing",
  pieceCount: 0,
  reading: "pending",
  estimate: "surface",
  references: null,
  photoCount: 0,
};
const result: SaleUnlockResult = {
  ...status({ unlocked: true, used: 1, remaining: 0 }),
  alreadyUnlocked: false,
  consumed: true,
};

beforeEach(() => {
  mocks.purchase = null;
  mocks.analysisLabel = "59 € TTC / mois";
  mocks.firstMonthDeductionCents = 0;
  mocks.startCheckout.mockReset();
  mocks.unlock.mockReset();
  mocks.track.mockReset();
  mocks.checkoutOpen.mockReset();
  mocks.checkoutOpen.mockReturnValue(true);
});
afterEach(cleanup);

/** Espaces insécables rendues en espaces simples, pour comparer un texte. */
const plainSpaces = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

describe("SaleUnlockPanel", () => {
  it("offers the single unlock of the free account and the items it opens, nothing else", () => {
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );

    expect(screen.getByRole("heading", { name: "Débloquer cette vente" })).toBeTruthy();
    expect(
      screen.getByText(
        "Votre déblocage gratuit est disponible : utilisez-le sur cette vente pour voir son analyse complète.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Déblocage du compte gratuit/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
    // Without a regime of its own (default), both terms of the open regimes are named.
    expect(
      screen.getByText(
        /l’enchère plafond ou l’offre plafond, l’estimation détaillée et les ventes comparables, la lecture des pièces/,
      ),
    ).toBeTruthy();
    // No countdown, no scarcity, no month: the free account comprises one unlock, and says so.
    expect(document.body.textContent).not.toMatch(
      /dernière chance|plus que|vite|expire|ce mois|par mois|chaque mois/i,
    );
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it("only promises the elements the sale really offers (no ceiling on a sale without a fee regime)", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        opens={{ ceiling: null, ceilingTerm: null, statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "l’estimation détaillée et les ventes comparables, la lecture des pièces, l’historique de la vente, l’urbanisme et le cadastre, les pièces du dossier et le rapport PDF",
    );
    expect(text).not.toContain("enchère plafond");
    expect(text).not.toContain("statistiques du tribunal");
  });

  it("names the ceiling with the label of the fee regime of the sale", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        opens={{ ceiling: "l’offre plafond", ceilingTerm: "offre plafond", statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("l’offre plafond, l’estimation détaillée");
    expect(document.body.textContent).not.toContain("enchère plafond");
  });

  it("tells at the confirmation that fees are estimated when the sale opens a ceiling", () => {
    const estimated =
      "Si l’annonce ne les donne pas, les frais sont estimés : vous pourrez les corriger ensuite.";
    const { unmount } = render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    // Only at the confirmation step, not before.
    expect(screen.queryByText(estimated)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    expect(screen.getByText(estimated)).toBeTruthy();
    unmount();

    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        opens={{ ceiling: null, ceilingTerm: null, statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    expect(screen.getByRole("group", { name: "Confirmer le déblocage" })).toBeTruthy();
    expect(screen.queryByText(estimated)).toBeNull();
  });

  it("asks for a confirmation before consuming anything, and can be cancelled", () => {
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );

    expect(
      screen.getByText(
        "Vous utilisez le déblocage compris dans votre compte gratuit. Il vous est rendu si la vente est retirée ou annulée avant d’avoir lieu (conditions générales, article 2).",
      ),
    ).toBeTruthy();
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByText(/Vous utilisez le déblocage/)).toBeNull();
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it("says the prices of the next sales before the unlock is used, only once that purchase is open", () => {
    const label = "Débloquer cette vente avec mon compte gratuit";
    const { unmount } = render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(screen.queryByTestId("unlock-next-sale")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(screen.queryByTestId("unlock-next-sale")).toBeNull();
    expect(mocks.track).not.toHaveBeenCalled();
    unmount();

    // Achat à l'unité ouvert, abonnement fermé : le prix de la vente, l'offre Analyse sans prix.
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    mocks.checkoutOpen.mockReturnValue(false);
    const closed = render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    // Avant tout clic : personne ne doit dépenser son déblocage pour apprendre le prix de la suite.
    expect(plainSpaces(screen.getByTestId("unlock-next-sale").textContent ?? "")).toBe(
      "Ensuite, chaque autre vente s’ouvre à l’unité pour 19 € TTC, ou toutes avec l’offre Analyse. Voir les tarifs",
    );
    expect(screen.getByRole("link", { name: "Voir les tarifs" }).getAttribute("href")).toBe(
      offersPathFromSale(saleId, "#tarifs"),
    );
    expect(mocks.track.mock.calls).toEqual([["prices_viewed", { spent: false }]]);
    closed.unmount();

    // Abonnement ouvert : son prix aussi, lu dans l'offre.
    mocks.checkoutOpen.mockReturnValue(true);
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    const text =
      "Ensuite, chaque autre vente s’ouvre à l’unité pour 19 € TTC, ou toutes avec l’offre Analyse (59 € TTC / mois, sans engagement). Voir les tarifs";
    expect(plainSpaces(screen.getByTestId("unlock-next-sale").textContent ?? "")).toBe(text);
    // Toujours là pendant la confirmation.
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(plainSpaces(screen.getByTestId("unlock-next-sale").textContent ?? "")).toBe(text);
  });

  it("unlocks once confirmed and reports the result", async () => {
    mocks.unlock.mockResolvedValue(result);
    const onUnlocked = vi.fn();
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        onUnlocked={onUnlocked}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));

    await waitFor(() => expect(onUnlocked).toHaveBeenCalledWith(result));
    expect(mocks.unlock).toHaveBeenCalledTimes(1);
    expect(mocks.unlock).toHaveBeenCalledWith(saleId);
    // La confirmation est mesurée une fois, sans identifiant de vente ni de compte.
    expect(mocks.track.mock.calls).toEqual([["sale_unlock_confirmed"]]);
  });

  it("does not let a second click go through while the first is running", async () => {
    let resolveUnlock: (value: SaleUnlockResult) => void = () => undefined;
    mocks.unlock.mockReturnValue(
      new Promise<SaleUnlockResult>((resolve) => (resolveUnlock = resolve)),
    );
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));
    const pending = screen.getByRole("button", { name: "Déblocage en cours…" });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pending);
    expect(mocks.unlock).toHaveBeenCalledTimes(1);

    resolveUnlock(result);
    await waitFor(() => expect(screen.queryByText("Déblocage en cours…")).toBeNull());
  });

  it("explains a technical failure without consuming, and lets the account retry", async () => {
    mocks.unlock.mockRejectedValue(new Error("boom"));
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));

    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
  });

  it("switches to the exhausted message when the quota was spent elsewhere in the meantime", async () => {
    const spentElsewhere = status({ used: 1, remaining: 0 });
    mocks.unlock.mockRejectedValue(new mocks.SaleUnlockQuotaReachedError(spentElsewhere));
    const onStatusStale = vi.fn();
    // Like the page: the state the refusal comes with becomes the `status` of the card.
    function Page() {
      const [known, setKnown] = useState(status());
      return (
        <SaleUnlockPanel
          saleId={saleId}
          status={known}
          unlocked={false}
          onStatusStale={(next) => {
            onStatusStale(next);
            if (next) setKnown(next);
          }}
          onUnlocked={vi.fn()}
        />
      );
    }
    render(<Page />);
    const liveRegion = screen.getByRole("status");

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));

    expect(
      await screen.findByRole("heading", {
        name: "Chiffrer aussi cette vente",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Voir la vente débloquée" }).parentElement?.textContent,
    ).toBe("Votre déblocage gratuit a servi pour une autre vente. Voir la vente débloquée");
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
    // Announced by the live region that stays mounted across the states, without naming the
    // subscription (its availability is not read there).
    expect(screen.getByRole("status").textContent).toBe(
      "Votre déblocage gratuit a servi pour une autre vente. Le compte gratuit ne débloque qu’une vente ; l’offre Analyse les ouvre toutes.",
    );
    expect(screen.getByRole("status")).toBe(liveRegion);
    // The page gets the state the refusal came with: nothing has to be read again.
    expect(onStatusStale.mock.calls).toEqual([[spentElsewhere]]);
  });

  it("points an account without unlock left to the offers page, with the price, when the subscription is open", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("heading", {
        name: "Chiffrer aussi cette vente",
      }),
    ).toBeTruthy();
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Votre déblocage gratuit a servi pour une autre vente. Voir la vente débloquée",
    );
    expect(text).toContain(
      "Pour ouvrir celle-ci aussi, passez à l’offre Analyse : elle ouvre toutes les ventes (contenu selon la vente).",
    );
    expect(text).toContain(
      "L’offre Analyse est un abonnement à 59\u00a0€\u00a0TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment.",
    );
    expect(screen.getByRole("link", { name: "Voir l’offre Analyse" }).getAttribute("href")).toBe(
      offersPathFromSale(saleId),
    );
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
  });

  it("never suggests subscribing while the subscription is closed", async () => {
    mocks.checkoutOpen.mockReturnValue(false);
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("L’offre Analyse n’est pas encore ouverte à la souscription.");
    expect(text).not.toMatch(/souscrire|59[ \u00a0]€|résiliable|passez/);
    expect(text).toContain(
      "Le compte gratuit ne débloque qu’une vente ; l’offre Analyse les ouvre toutes.",
    );
    // The primary action is the opening request (loaded on demand), not a link to a page that
    // cannot sell it yet.
    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });

  it("promises nothing about the subscription while its availability is unknown", () => {
    mocks.checkoutOpen.mockReturnValue(null);
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/souscri|59[ \u00a0]€|résiliable|pas encore ouverte|passez|19/);
    // What opening gives, without a price; no way to the offers until the offer is read.
    expect(text).toContain("Sur cette vente : l’analyse complète de la vente (");
    expect(screen.queryByRole("link", { name: "Voir l’offre Analyse" })).toBeNull();
    expect(container.querySelector('a[href^="/offres"]')).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays neutral when the offer cannot be read: never « pas encore ouverte », no price", () => {
    mocks.checkoutOpen.mockReturnValue("error");
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/pas encore ouverte|souscri|€|résiliable|passez/);
    expect(text).toContain(
      "Le compte gratuit ne débloque qu’une vente ; l’offre Analyse les ouvre toutes.",
    );
    expect(screen.getByRole("link", { name: "Voir l’offre Analyse" }).getAttribute("href")).toBe(
      offersPathFromSale(saleId),
    );
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
  });

  it("links an account without unlock left to the sale it already opened", () => {
    for (const open of [true, false, null]) {
      mocks.checkoutOpen.mockReturnValue(open);
      const view = render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status({ used: 1, remaining: 0 })}
          unlocked={false}
          onUnlocked={vi.fn()}
        />,
      );
      expect(
        screen.getByRole("link", { name: "Voir la vente débloquée" }).getAttribute("href"),
      ).toBe("/compte/ventes-debloquees");
      view.unmount();
    }
  });

  it("names no month and no reset date once the unlock is spent", () => {
    mocks.checkoutOpen.mockReturnValue(false);
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    expect(document.body.textContent).not.toMatch(/mois|1er|remis|reviennent|pourrez la débloquer/);
  });

  it("gives each of its three cards the « debloquer » anchor the previews link to", () => {
    const { container, rerender } = render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(container.querySelector("section#debloquer")).toBeTruthy();

    rerender(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ used: 1, remaining: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    expect(container.querySelector("section#debloquer")).toBeTruthy();

    rerender(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked: true, used: 1, remaining: 0 })}
        unlocked
        onUnlocked={vi.fn()}
      />,
    );
    expect(container.querySelector("section#debloquer")).toBeTruthy();
  });

  it("offers no button for a sale the database would refuse to unlock", () => {
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlockable: false })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    expect(container.textContent).toContain(
      "Cette vente ne peut pas être débloquée pour le moment.",
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector("#debloquer")).toBeNull();
    expect(mocks.unlock).not.toHaveBeenCalled();
  });

  it("still shows an unlocked sale without a ceiling as unlocked", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked: true, unlockable: true, used: 1, remaining: 0 })}
        unlocked
        opens={{ ceiling: null, ceilingTerm: null, statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Cette vente est débloquée" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/est prête|est prêt\b/);
  });

  it("moves the focus to the confirmation and says where the unlock is recorded", () => {
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Confirmer le déblocage" }),
    );
    const group = screen.getByRole("group", { name: "Confirmer le déblocage" });
    expect(group.textContent).toContain(
      "Le déblocage est enregistré sur votre compte (vente et date).",
    );
    expect(
      screen.getByRole("link", { name: "Politique de confidentialité" }).getAttribute("href"),
    ).toBe("/privacy");
  });

  it("announces the pending unlock", async () => {
    mocks.unlock.mockReturnValue(new Promise(() => undefined));
    render(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Déblocage en cours…"));
  });

  it("puts the focus on the result of an unlock made a moment ago", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked: true, used: 1, remaining: 0 })}
        unlocked
        announce
        opens={{ ceiling: "l’enchère plafond", ceilingTerm: "enchère plafond", statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Votre enchère plafond est débloquée" }),
    );
  });

  it("recalls what an unlocked sale gives, and what stays on Analyse", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked: true, used: 1, remaining: 0 })}
        unlocked
        opens={{ ceiling: null, ceilingTerm: null, statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Cette vente est débloquée" })).toBeTruthy();
    expect(
      screen.getByText(
        /^Ouvert pour cette vente, tant qu’elle est en ligne \(24 mois au plus\) : l’analyse complète de la vente \(l’estimation détaillée/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Le partage d’un rapport par lien, l’export CSV et l’espace de travail restent réservés/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Ces éléments sont une aide à la décision : ils ne constituent ni un conseil juridique ni un conseil financier.",
      ),
    ).toBeTruthy();
    // No count left once the sale is unlocked: the free account comprises this one.
    expect(document.body.textContent).not.toMatch(/Il vous reste|ce mois-ci/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the open ceiling, then what is open and for how long, then the reserve", () => {
    const { container } = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked: true, used: 1, remaining: 0 })}
        unlocked
        opens={{ ceiling: "l’enchère plafond", ceilingTerm: "enchère plafond", statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );

    const heading = screen.getByRole("heading", { name: "Votre enchère plafond est débloquée" });
    const open = screen.getByText(
      /^Ouvert pour cette vente, tant qu’elle est en ligne \(24 mois au plus\) : l’analyse complète de la vente \(l’enchère plafond, l’estimation détaillée/,
    );
    const reserve = screen.getByText(
      "Ces éléments sont une aide à la décision : ils ne constituent ni un conseil juridique ni un conseil financier, et l’enchère plafond est une simulation fondée sur des hypothèses modifiables.",
    );
    expect(open.textContent).toMatch(
      /Le partage d’un rapport par lien, l’export CSV et l’espace de travail restent réservés à l’offre Analyse\.$/,
    );
    // Document order: heading, what is open and until when, the decision-aid reserve.
    const order = [heading, open, reserve];
    for (let index = 1; index < order.length; index += 1) {
      expect(
        order[index - 1].compareDocumentPosition(order[index]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    // Le montant et le lien vers le calcul sont dans le panneau de décision, à côté.
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).not.toMatch(/Il vous reste|ce mois-ci/);
    expect(container.textContent).not.toContain("Cette vente est débloquée");
  });

  it("names the ready ceiling with the term of the regime, or « plafond » when both apply", () => {
    const unlockedStatus = status({ unlocked: true, used: 1, remaining: 0 });
    const online = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={unlockedStatus}
        unlocked
        opens={{ ceiling: "l’offre plafond", ceilingTerm: "offre plafond", statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Votre offre plafond est débloquée" })).toBeTruthy();
    online.unmount();

    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={unlockedStatus}
        unlocked
        opens={{
          ceiling: "l’enchère plafond ou l’offre plafond",
          ceilingTerm: null,
          statistics: false,
        }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Votre plafond est débloqué" })).toBeTruthy();
  });

  it("never promises a ceiling for a sale that has none, nor the term of another regime", () => {
    const unlockedStatus = status({ unlocked: true, used: 1, remaining: 0 });
    const online = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={unlockedStatus}
        unlocked
        opens={{ ceiling: "l’offre plafond", ceilingTerm: "offre plafond", statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(online.container.textContent).toContain("et l’offre plafond est une simulation");
    expect(online.container.textContent).not.toMatch(/enchère plafond/i);
    online.unmount();

    const none = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={unlockedStatus}
        unlocked
        opens={{ ceiling: null, ceilingTerm: null, statistics: false }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(none.container.textContent).not.toMatch(/plafond/i);
  });

  it("renders nothing before the status is known and for an Analyse account", () => {
    const pending = render(
      <SaleUnlockPanel saleId={saleId} status={null} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(pending.container.textContent).toBe("");
    pending.unmount();

    const analysis = render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ analysisAccess: true, limit: null, remaining: null, used: 0 })}
        unlocked={false}
        onUnlocked={vi.fn()}
      />,
    );
    expect(analysis.container.textContent).toBe("");
  });

  describe("ceiling that will stay to be completed (P4)", () => {
    const opens = {
      ceiling: "l’enchère plafond",
      ceilingTerm: "enchère plafond",
      statistics: false,
      ceilingGap: { reason: "surface absente", surface: true },
    };

    it("warns before the confirmation, and only then, without changing the unlock", async () => {
      mocks.unlock.mockResolvedValue(result);
      const onUnlocked = vi.fn();
      render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status()}
          unlocked={false}
          opens={opens}
          onUnlocked={onUnlocked}
        />,
      );
      expect(screen.queryByTestId("unlock-ceiling-gap")).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
      );
      const group = screen.getByRole("group", { name: "Confirmer le déblocage" });
      const warning = screen.getByTestId("unlock-ceiling-gap");
      expect(group.contains(warning)).toBe(true);
      expect(warning.textContent).toBe(
        "L’enchère plafond restera à compléter : surface absente. Vous pourrez saisir dans « Mon dossier » la surface lue dans les pièces.",
      );
      // The warning comes before the button that consumes the unlock.
      const confirm = screen.getByRole("button", { name: "Confirmer le déblocage" });
      expect(
        warning.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // Information only: the unlock goes through exactly as without the warning.
      fireEvent.click(confirm);
      await waitFor(() => expect(onUnlocked).toHaveBeenCalledWith(result));
      expect(mocks.unlock).toHaveBeenCalledTimes(1);
    });

    it("names « le plafond » while both terms are possible, and says nothing without a ceiling", () => {
      const both = render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status()}
          unlocked={false}
          opens={{
            ...opens,
            ceiling: "l’enchère plafond ou l’offre plafond",
            ceilingTerm: null,
            ceilingGap: { reason: "données de l’annonce contradictoires", surface: false },
          }}
          onUnlocked={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
      );
      expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
        "Le plafond restera à compléter : données de l’annonce contradictoires.",
      );
      both.unmount();

      render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status()}
          unlocked={false}
          opens={{ ...opens, ceiling: null, ceilingTerm: null }}
          onUnlocked={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
      );
      expect(screen.queryByTestId("unlock-ceiling-gap")).toBeNull();
    });

    it("asks for nothing to complete when the listing mentions partial rights", () => {
      const refused = {
        ...opens,
        ceilingGap: {
          reason: "l’annonce mentionne un usufruit",
          surface: false,
          refused: true as const,
        },
      };
      const panel = (unlocked: boolean) => (
        <SaleUnlockPanel
          saleId={saleId}
          status={status(unlocked ? { unlocked, used: 1, remaining: 0 } : {})}
          unlocked={unlocked}
          opens={refused}
          onUnlocked={vi.fn()}
        />
      );
      const { unmount } = render(panel(false));
      fireEvent.click(
        screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
      );
      expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
        "Plafond non calculé : l’annonce mentionne un usufruit. Après le déblocage, vous pourrez saisir votre prix au m².",
      );
      unmount();
      render(panel(true));
      expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
        "Plafond non calculé : l’annonce mentionne un usufruit. Vous pouvez saisir votre prix au m² dans les hypothèses du plafond.",
      );
    });

    it("does not title an unlocked sale « plafond débloqué » while the ceiling is not computed", () => {
      render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status({ unlocked: true, used: 1, remaining: 0 })}
          unlocked
          opens={opens}
          onUnlocked={vi.fn()}
        />,
      );
      expect(screen.getByRole("heading", { name: "Cette vente est débloquée" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: /plafond est débloquée/ })).toBeNull();
      expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
        "Votre enchère plafond reste à compléter : surface absente. Saisissez dans « Mon dossier » la surface lue dans les pièces pour la calculer.",
      );
      expect(
        screen
          .getByRole("link", { name: "Saisir la surface lue dans les pièces" })
          .getAttribute("href"),
      ).toBe("#mon-dossier");
      expect(screen.getAllByRole("link")).toHaveLength(1);
    });

    it("offers no link to a calculation that a valuation conflict suspends", () => {
      render(
        <SaleUnlockPanel
          saleId={saleId}
          status={status({ unlocked: true, used: 1, remaining: 0 })}
          unlocked
          opens={{
            ...opens,
            ceilingGap: { reason: "données de l’annonce contradictoires", surface: false },
          }}
          onUnlocked={vi.fn()}
        />,
      );
      expect(screen.getByRole("heading", { name: "Cette vente est débloquée" })).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
    });
  });
});

describe("SaleUnlockPanel, achat d'une vente à l'unité (lot 3)", () => {
  const spent = (overrides: Partial<SaleUnlockStatus> = {}) =>
    status({ used: 1, remaining: 0, ...overrides });
  const nbsp = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  const bodyText = () => nbsp(document.body.textContent ?? "");
  const openPurchase = (label = "19 € TTC", amountCents = 1900) => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.purchase = { label, amountCents };
  };

  it("with a credit left: its own title and button, the same two-step confirmation, no purchase", async () => {
    openPurchase();
    mocks.unlock.mockResolvedValue(result);
    const onUnlocked = vi.fn();
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent({ credits: 1 })}
        unlocked={false}
        onUnlocked={onUnlocked}
      />,
    );

    expect(screen.getByRole("heading", { name: "Vous avez un crédit de déblocage" })).toBeTruthy();
    expect(
      screen.getByText(
        "Une vente que vous aviez achetée n’a pas eu lieu ou n’était plus disponible : son déblocage vous est rendu.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Ouvrir cette vente pour|Acheter cette vente/)).toBeNull();
    // The page reads the offer once for every state of the card; the credit names no price from it.
    expect(document.body.textContent).not.toMatch(/19\s€/);
    expect(mocks.track).not.toHaveBeenCalledWith("prices_viewed", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Débloquer cette vente avec mon crédit" }));
    expect(
      screen.getByText(
        "Ce déblocage utilise votre crédit : il ne servira plus pour une autre vente. Il vous est rendu de nouveau si cette vente est retirée ou annulée avant d’avoir lieu.",
      ),
    ).toBeTruthy();
    expect(mocks.unlock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledWith(result));
    expect(mocks.unlock).toHaveBeenCalledWith(saleId);
  });

  it("purchase closed: exactly the current screen, nothing mentions a purchase", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(
      screen.getByText(
        /Pour ouvrir celle-ci aussi, passez à l’offre Analyse : elle ouvre toutes les ventes \(contenu selon la vente\)\./,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voir l’offre Analyse" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voir l’offre Analyse" }).className).toContain(
      "rounded-full",
    );
    expect(bodyText()).not.toMatch(/Acheter|Ouvrir cette vente|à l’unité|19 €|24 mois/);
    expect(bodyText()).toContain("Sur cette vente : l’analyse complète de la vente (");
  });

  it("purchase and subscription open: the two prices in one sentence, this sale as the main button", () => {
    openPurchase();
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );

    // No more side-by-side cards: a single heading, the card's own.
    expect(screen.queryAllByRole("heading", { level: 3 })).toEqual([]);
    const text = bodyText();
    expect(text).toContain(
      "L’achat de cette vente ouvre, pour elle seulement : l’analyse complète de la vente (",
    );
    expect(text).toContain(
      ". Elle reste accessible tant qu’elle est en ligne, dans la limite de 24 mois.",
    );
    expect(nbsp(screen.getByTestId("sale-purchase-offer").textContent ?? "")).toBe(
      "19 € TTC pour cette vente, en paiement unique, ou l’abonnement Analyse à 59 € TTC / mois, résiliable à tout moment, qui ouvre toutes les ventes (contenu selon la vente).",
    );
    expect(text).not.toContain("Recommandée");
    expect(mocks.track.mock.calls).toEqual([["prices_viewed", { spent: true }]]);
    expect(text).toContain(
      "Si vous vous abonnez dans les 30 jours, ces 19 € TTC sont déduits de votre premier mois.",
    );
    expect(text).not.toContain("sont déduits : ");
    const buy = screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" });
    const subscribe = screen.getByRole("link", { name: "Voir l’offre Analyse" });
    expect(subscribe.getAttribute("href")).toBe(offersPathFromSale(saleId, "#tarifs"));
    expect(buy.compareDocumentPosition(subscribe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(subscribe);
    expect(mocks.track).toHaveBeenLastCalledWith("buy_clicked", {
      product: "subscription",
    });
    expect(screen.queryByRole("button", { name: "Me prévenir de l’ouverture" })).toBeNull();
    // No countdown, no scarcity, no pressure to bid.
    expect(text).not.toMatch(/dernière chance|plus que|vite|expire|enchérissez/i);
  });

  it("purchase open, subscription closed: this sale alone, then the opening request", async () => {
    mocks.checkoutOpen.mockReturnValue(false);
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(nbsp(screen.getByTestId("sale-purchase-offer").textContent ?? "")).toBe(
      "19 € TTC pour cette vente, en paiement unique.",
    );
    expect(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" })).toBeTruthy();
    const text = bodyText();
    expect(text).toContain("L’offre Analyse n’est pas encore ouverte à la souscription.");
    expect(text).not.toMatch(/59 €|résiliable|déduits/);
    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Voir l’offre Analyse" })).toBeNull();
  });

  it("purchase open with purchases to deduct: the first month says what is deducted", () => {
    openPurchase();
    mocks.firstMonthDeductionCents = 1900;
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    const text = bodyText();
    expect(text).toContain(
      "Vos achats à l’unité des 30 derniers jours sont déduits : 40 € le premier mois, puis 59 € par mois.",
    );
    expect(text).not.toContain("Si vous vous abonnez dans les 30 jours");
  });

  it("writes no amount by hand: another price changes every text", () => {
    openPurchase("25 € TTC", 2500);
    mocks.analysisLabel = "99 € TTC / mois";
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    const text = bodyText();
    expect(text).toContain("Ouvrir cette vente pour 25 € TTC");
    expect(text).toContain("25 € TTC pour cette vente, en paiement unique");
    expect(text).toContain("l’abonnement Analyse à 99 € TTC / mois, résiliable à tout moment");
    expect(text).toContain("ces 25 € TTC sont déduits");
    expect(text).not.toMatch(/19 €|59 €/);
  });

  it("collects the consent before the payment: two unchecked boxes, the button disabled until both", async () => {
    openPurchase();
    mocks.startCheckout.mockResolvedValue({ url: "https://checkout.stripe.test/s" });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    try {
      render(
        <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));

      const group = screen.getByRole("group", { name: "Avant le paiement" });
      const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(boxes).toHaveLength(2);
      expect(boxes.every((box) => !box.checked)).toBe(true);
      expect(document.activeElement).toBe(boxes[0]);
      expect(group.textContent).toContain(
        "Je demande à accéder immédiatement à l’analyse de cette vente et je reconnais perdre mon droit de rétractation une fois l’accès fourni.",
      );
      expect(group.textContent).toContain(
        "Si la vente est retirée ou annulée avant d’avoir lieu, votre achat devient un crédit pour débloquer une autre vente. Il n’est pas remboursé.",
      );
      // Pas de « dans Mon compte » : le bloc de rétractation n'y paraît qu'avec un abonnement.
      expect(group.textContent).toContain(
        "Pour exercer votre droit de rétractation tant qu’il s’applique, utilisez le lien « Renoncer au contrat ici », en bas de chaque page du site, après connexion.",
      );
      expect(screen.getByRole("link", { name: "conditions générales" }).getAttribute("href")).toBe(
        "/conditions-generales",
      );

      const pay = screen.getByRole("button", { name: "Commander avec obligation de paiement" });
      expect((pay as HTMLButtonElement).disabled).toBe(true);
      const why = document.getElementById(pay.getAttribute("aria-describedby") ?? "");
      expect(why?.textContent).toBe("Cochez les deux cases pour accéder au paiement.");

      fireEvent.click(boxes[0]);
      expect((pay as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(pay);
      expect(mocks.startCheckout).not.toHaveBeenCalled();

      fireEvent.click(boxes[1]);
      expect((pay as HTMLButtonElement).disabled).toBe(false);
      expect(pay.getAttribute("aria-describedby")).toBeNull();
      fireEvent.click(pay);

      await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.stripe.test/s"));
      // Mesure : les choix affichés, le clic sur l'achat, puis la page de paiement obtenue.
      expect(mocks.track.mock.calls).toEqual([
        ["prices_viewed", { spent: true }],
        ["buy_clicked", { product: "unit" }],
        ["checkout_started", { product: "unit" }],
      ]);
      // The credits before leaving for Stripe, to recognise a purchase turned into a credit.
      expect(window.sessionStorage.getItem(`immojudis:achat-vente:credits-avant:${saleId}`)).toBe(
        "0",
      );
      expect(mocks.startCheckout).toHaveBeenCalledWith({
        saleId,
        consent: expect.objectContaining({
          termsAccepted: true,
          paymentObligationAcknowledged: true,
          immediatePerformanceRequested: true,
          withdrawalInformationAcknowledged: true,
          withdrawalWaiverAcknowledged: true,
        }),
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fiche sans pièce ni estimation : avertie au-dessus du bouton et dans le récapitulatif, sans case de plus", () => {
    openPurchase();
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent()}
        unlocked={false}
        contents={sparseContents}
        onUnlocked={vi.fn()}
      />,
    );
    const warning =
      "À ce jour, cette fiche ne contient ni pièce ni estimation. Nous ne pouvons pas dire si elles seront ajoutées. Le déblocage ouvre seulement : l’enchère plafond ou l’offre plafond, l’historique de la vente, les statistiques du tribunal, l’urbanisme et le cadastre, ainsi que le rapport PDF.";
    expect(screen.getByTestId("sale-sheet-warning").textContent).toBe(warning);
    expect(bodyText()).not.toMatch(/lecture des pièces|les pièces du dossier|estimation détaillée/);
    const open = screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" });
    const list = screen.getByRole("list", { name: "Ce que contient cette fiche" });
    expect(list.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(open);
    const recap = screen.getByRole("group", { name: "Avant le paiement" });
    expect(within(recap).getByTestId("sale-sheet-warning").textContent).toBe(warning);
    expect(within(recap).getAllByRole("listitem")).toHaveLength(5);
    expect(within(recap).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("déblocage gratuit d'une fiche presque vide : averti, sans promesse d'analyse complète", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        contents={sparseContents}
        opens={{
          ceiling: "l’enchère plafond",
          ceilingTerm: "enchère plafond",
          statistics: true,
          ceilingGap: { reason: "surface absente", surface: true },
        }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sale-sheet-warning")).toBeTruthy();
    expect(bodyText()).not.toContain("analyse complète");
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    // Aucune pièce : pas de surface à y lire.
    expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
      "L’enchère plafond restera à compléter : surface absente. Vous pourrez saisir dans « Mon dossier » la surface du bien, si vous la connaissez.",
    );
  });

  it("fiche presque vide dont la fiche ouverte montre des ventes de référence : elles sont citées", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status()}
        unlocked={false}
        contents={{ ...sparseContents, estimate: "approximate_location", references: "sales" }}
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sale-sheet-warning").textContent).toMatch(
      /ni pièce ni estimation fiable\..*ouvre seulement : .*les ventes de référence à proximité, l’historique/,
    );
  });

  it.each([false, true])("terrain (débloqué : %s) : pas de plafond, rien à saisir", (unlocked) => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={status({ unlocked })}
        unlocked={unlocked}
        opens={{
          ceiling: "l’enchère plafond",
          ceilingTerm: "enchère plafond",
          statistics: true,
          ceilingGap: { reason: "terrain", surface: false, land: true },
        }}
        onUnlocked={vi.fn()}
      />,
    );
    if (!unlocked) {
      fireEvent.click(
        screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
      );
    }
    expect(screen.getByTestId("unlock-ceiling-gap").textContent).toBe(
      "Plafond non calculé pour un terrain.",
    );
    expect(screen.queryByRole("link", { name: /Saisir la surface/ })).toBeNull();
  });

  it("cancelling the consent goes back to the two choices, without paying", () => {
    openPurchase();
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("group", { name: "Avant le paiement" })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/Ouvrir cette vente pour 19/);
    expect(mocks.startCheckout).not.toHaveBeenCalled();
  });

  it.each([
    ["analysis_access", "Votre compte a déjà accès à toutes les ventes : il n’y a rien à acheter."],
    [
      "free_unlock_available",
      "Votre compte gratuit peut encore débloquer une vente : utilisez-le pour celle-ci, sans paiement.",
    ],
    [
      "credit_available",
      "Vous avez un crédit de déblocage : utilisez-le pour cette vente, sans paiement.",
    ],
    [
      "already_unlocked",
      "Cette vente est déjà débloquée pour votre compte : la fiche se recharge.",
    ],
    ["sale_not_unlockable", "Cette vente ne peut pas être débloquée pour le moment."],
  ])("explains the refusal %s and reads the account state again", async (code, message) => {
    openPurchase();
    mocks.startCheckout.mockRejectedValue(
      Object.assign(new Error("Refusé."), { status: 409, code }),
    );
    const onStatusStale = vi.fn();
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent()}
        unlocked={false}
        onStatusStale={onStatusStale}
        onUnlocked={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));

    await waitFor(() => expect(onStatusStale).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("sale-unlock-notice").textContent).toBe(message);
    expect(screen.getByRole("status").textContent).toBe(message);
    // Un paiement refusé n'est pas un paiement ouvert.
    expect(mocks.track).not.toHaveBeenCalledWith("checkout_started", expect.anything());
  });

  it("keeps the refusal on screen once the state read again offers the free unlock", async () => {
    openPurchase();
    mocks.startCheckout.mockRejectedValue(
      Object.assign(new Error("Refusé."), { status: 409, code: "free_unlock_available" }),
    );
    const view = render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));
    await screen.findByTestId("sale-unlock-notice");

    view.rerender(
      <SaleUnlockPanel saleId={saleId} status={status()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
    expect(screen.getByTestId("sale-unlock-notice").textContent).toContain(
      "Votre compte gratuit peut encore débloquer une vente",
    );
  });

  it("shows another failure as an error, and the consent stays to retry", async () => {
    openPurchase();
    mocks.startCheckout.mockRejectedValue(
      Object.assign(new Error("Achat indisponible."), { status: 503 }),
    );
    render(
      <SaleUnlockPanel saleId={saleId} status={spent()} unlocked={false} onUnlocked={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Commander avec obligation de paiement" }));
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("group", { name: "Avant le paiement" })).toBeTruthy();
  });

  it("back from the payment, not confirmed yet: says it is in progress, offers nothing else", () => {
    openPurchase();
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent()}
        unlocked={false}
        purchaseReturn="pending"
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sale-purchase-return").textContent).toBe(
      "Paiement reçu. L’ouverture de la vente est en cours…",
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Paiement reçu. L’ouverture de la vente est en cours…",
    );
    expect(screen.queryByRole("button", { name: /Ouvrir cette vente|Acheter/ })).toBeNull();
    expect(bodyText()).not.toMatch(/débloquée|19 €/);
  });

  it("back from the payment, never confirmed: says what to do, never « débloquée »", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent()}
        unlocked={false}
        purchaseReturn="delayed"
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sale-purchase-return").textContent).toBe(
      "Paiement reçu, mais l’ouverture de la vente n’est pas encore confirmée. Rechargez la page dans quelques minutes. Si la vente n’est toujours pas ouverte, écrivez-nous depuis la page Contact en indiquant cette vente.",
    );
    expect(screen.getByRole("button", { name: "Recharger la page" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Écrire au support" }).getAttribute("href")).toBe(
      "/contact",
    );
    expect(bodyText()).not.toMatch(/débloquée/);
  });

  it("back from the payment, turned into a credit: says so at once, without the fallback", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent({ credits: 1, unlockable: false })}
        unlocked={false}
        purchaseReturn="credited"
        onUnlocked={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sale-purchase-return").textContent).toBe(
      "Paiement reçu. Cette vente n’était plus disponible : votre achat est devenu un crédit pour débloquer une autre vente.",
    );
    expect(screen.getByRole("status").textContent).toContain("devenu un crédit");
    expect(screen.getByRole("link", { name: "Choisir une autre vente" }).getAttribute("href")).toBe(
      "/sales",
    );
    expect(screen.queryByRole("button", { name: "Recharger la page" })).toBeNull();
    expect(bodyText()).not.toMatch(/débloquée|rembours/);
  });

  it("back from the payment, confirmed: the unlocked card takes the focus", () => {
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent({ unlocked: true })}
        unlocked
        announce
        onUnlocked={vi.fn()}
      />,
    );
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toMatch(/débloquée/);
    expect(document.activeElement).toBe(heading);
  });
});

describe("SaleUnlockPanel, déblocage épuisé : le bloc unique d'ouverture", () => {
  const spent = (overrides: Partial<SaleUnlockStatus> = {}) =>
    status({ used: 1, remaining: 0, ...overrides });
  const nbsp = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  const renderSpent = (opens?: Parameters<typeof SaleUnlockPanel>[0]["opens"]) =>
    render(
      <SaleUnlockPanel
        saleId={saleId}
        status={spent()}
        unlocked={false}
        opens={opens}
        onUnlocked={vi.fn()}
      />,
    );

  it("titles the card « Chiffrer aussi cette vente », or « Analyse complète » when no ceiling would be computed", () => {
    const cases: Array<[Parameters<typeof SaleUnlockPanel>[0]["opens"], string]> = [
      [
        { ceiling: "l’enchère plafond", ceilingTerm: "enchère plafond", statistics: true },
        "Chiffrer aussi cette vente",
      ],
      [
        { ceiling: "l’offre plafond", ceilingTerm: "offre plafond", statistics: false },
        "Chiffrer aussi cette vente",
      ],
      [
        {
          ceiling: "l’enchère plafond ou l’offre plafond",
          ceilingTerm: "enchère plafond ou offre plafond",
          statistics: false,
        },
        "Chiffrer aussi cette vente",
      ],
      // Vente sans plafond (vente domaniale, régime fermé).
      [
        { ceiling: null, ceilingTerm: null, statistics: false },
        "Analyse complète : fermée pour cette vente",
      ],
      // Plafond qui resterait à compléter : on ne titre pas sur un plafond qui ne serait pas chiffré.
      [
        {
          ceiling: "l’enchère plafond",
          ceilingTerm: "enchère plafond",
          statistics: false,
          ceilingGap: { reason: "surface absente", surface: true },
        },
        "Analyse complète : fermée pour cette vente",
      ],
    ];
    for (const [opens, title] of cases) {
      const view = renderSpent(opens);
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(title);
      view.unmount();
    }
  });

  it("says what opening gives: « L’achat de cette vente ouvre » with the 24 months only when the purchase is open", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    const open = renderSpent({ ceiling: null, ceilingTerm: null, statistics: false });
    expect(nbsp(document.body.textContent ?? "")).toContain(
      "L’achat de cette vente ouvre, pour elle seulement : l’analyse complète de la vente (l’estimation détaillée et les ventes comparables, la lecture des pièces, l’historique de la vente, l’urbanisme et le cadastre, les pièces du dossier et le rapport PDF). Elle reste accessible tant qu’elle est en ligne, dans la limite de 24 mois.",
    );
    open.unmount();

    mocks.purchase = null;
    renderSpent({ ceiling: null, ceilingTerm: null, statistics: false });
    const text = nbsp(document.body.textContent ?? "");
    expect(text).toContain(
      "Sur cette vente : l’analyse complète de la vente (l’estimation détaillée et les ventes comparables, la lecture des pièces, l’historique de la vente, l’urbanisme et le cadastre, les pièces du dossier et le rapport PDF).",
    );
    expect(text).not.toContain("24 mois");
    expect(text).not.toContain("L’achat de cette vente");
  });

  it("subscription alone: the way to the offer, with its terms read from the offer", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.analysisLabel = "49 € TTC / mois";
    renderSpent();
    const text = nbsp(document.body.textContent ?? "");
    expect(text).toContain(
      "Pour ouvrir celle-ci aussi, passez à l’offre Analyse : elle ouvre toutes les ventes (contenu selon la vente). L’offre Analyse est un abonnement à 49 € TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment.",
    );
    expect(screen.getByRole("link", { name: "Voir l’offre Analyse" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ouvrir cette vente/ })).toBeNull();
  });

  it("nothing open: the current sentences and the opening request", async () => {
    mocks.checkoutOpen.mockReturnValue(false);
    renderSpent();
    expect(nbsp(document.body.textContent ?? "")).toContain(
      "Le compte gratuit ne débloque qu’une vente ; l’offre Analyse les ouvre toutes. L’offre Analyse n’est pas encore ouverte à la souscription.",
    );
    expect(await screen.findByRole("button", { name: "Me prévenir de l’ouverture" })).toBeTruthy();
  });

  it("« Ouvrir cette vente pour 19 € » only opens the summary: no payment until both boxes are checked", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    mocks.startCheckout.mockResolvedValue({ url: "https://checkout.stripe.test/s" });
    renderSpent();

    fireEvent.click(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" }));
    expect(mocks.startCheckout).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "Avant le paiement" })).toBeTruthy();
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.checked)).toEqual([false, false]);
    const pay = screen.getByRole("button", { name: "Commander avec obligation de paiement" });

    // Ni sans case, ni avec une seule des deux.
    fireEvent.click(pay);
    fireEvent.click(boxes[0]);
    fireEvent.click(pay);
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    fireEvent.click(pay);
    expect(mocks.startCheckout).not.toHaveBeenCalled();
    expect((pay as HTMLButtonElement).disabled).toBe(true);
  });

  it("says before the button and the boxes that the ceiling will stay to be completed", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    renderSpent({
      ceiling: "l’enchère plafond",
      ceilingTerm: "enchère plafond",
      statistics: false,
      ceilingGap: { reason: "surface absente", surface: true },
    });
    const warning = screen.getByTestId("unlock-ceiling-gap");
    expect(warning.textContent).toBe(
      "L’enchère plafond restera à compléter : surface absente. Vous pourrez saisir dans « Mon dossier » la surface lue dans les pièces.",
    );
    const buy = screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" });
    expect(warning.compareDocumentPosition(buy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(buy);
    for (const box of screen.getAllByRole("checkbox")) {
      expect(warning.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByTestId("unlock-ceiling-gap")).toBe(warning);
  });

  it("says nothing about a gap for a sale without a ceiling", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.purchase = { label: "19 € TTC", amountCents: 1900 };
    renderSpent({
      ceiling: null,
      ceilingTerm: null,
      statistics: false,
      ceilingGap: { reason: "surface absente", surface: true },
    });
    expect(screen.queryByTestId("unlock-ceiling-gap")).toBeNull();
    expect(document.body.textContent).not.toContain("restera à compléter");
  });

  it("never names « cette fiche » as the one the free unlock was for, nor offers to choose it", () => {
    for (const open of [true, false, null, "error"] as const) {
      mocks.checkoutOpen.mockReturnValue(open);
      const view = renderSpent();
      expect(document.body.textContent).not.toMatch(/cette fiche|choisi/i);
      view.unmount();
    }
  });
});

describe("SaleUnlockPanel, « Voir comment l’ouvrir » mène au titre de la carte", () => {
  it("puts the focus on the title in every state of the card, with or without a button", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const spent = status({ used: 1, remaining: 0 });
    const cases: Array<[string, SaleUnlockStatus, boolean | null | "error", "pending" | null]> = [
      ["free unlock", status(), true, null],
      ["credit", { ...spent, credits: 1 }, true, null],
      ["subscription alone", spent, true, null],
      ["offer unreadable", spent, "error", null],
      ["offer being read", spent, null, null],
      ["offer closed", spent, false, null],
      ["payment return", spent, true, "pending"],
    ];
    for (const [name, current, open, purchaseReturn] of cases) {
      mocks.checkoutOpen.mockReturnValue(open);
      const view = render(
        <SaleUnlockPanel
          saleId={saleId}
          status={current}
          unlocked={false}
          purchaseReturn={purchaseReturn}
          onUnlocked={vi.fn()}
        />,
      );
      expect(focusUnlockPanel(), name).toBe(true);
      const heading = screen.getByRole("heading", { level: 2 });
      expect(document.activeElement, name).toBe(heading);
      expect(heading.getAttribute("tabindex"), name).toBe("-1");
      view.unmount();
    }
  });
});

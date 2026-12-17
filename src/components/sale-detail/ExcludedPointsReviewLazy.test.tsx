// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoadBoundary } from "@/components/ui/load-boundary";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({ profile: vi.fn(), reviewModule: vi.fn() }));
vi.mock("@/hooks/use-investor-profile", () => ({ useInvestorProfile: mocks.profile }));
// Le `next/dynamic` de l'App Router (alias posé par Next au build), dont le téléchargement rejeté
// remonte à la limite d'erreur ; celui que Vitest résout sans l'alias l'avale.
vi.mock("next/dynamic", async () => await vi.importActual("next/dist/api/app-dynamic"));

const loaded = (excludedPoints: string[] | null, failed = false) => ({
  profile: excludedPoints
    ? {
        downPaymentEur: null,
        targetMarginPct: null,
        worksPerM2Eur: null,
        strategy: null,
        excludedPoints,
      }
    : null,
  loading: false,
  failed,
  retry: vi.fn(),
  retrying: false,
});

/**
 * Chaque test part sans module du bilan déjà téléchargé. `reviewModule` compte les téléchargements
 * du module, et lève pour simuler un échec (réseau coupé).
 */
async function renderReview(
  props: {
    access?: SaleAccessMode;
    publicDemo?: boolean;
    userId?: string;
    sale?: AuctionSale;
  } = {},
) {
  vi.resetModules();
  vi.doMock("./ExcludedPointsReview", () => {
    mocks.reviewModule();
    return {
      ExcludedPointsReview: ({ points }: { points: string[] }) => (
        <section>bilan : {points.join(",")}</section>
      ),
    };
  });
  const { ExcludedPointsReviewLazy } = await import("./ExcludedPointsReviewLazy");
  return render(
    // Ce qui remonterait jusqu'à la page d'erreur du site.
    <LoadBoundary fallback="page d’erreur">
      <ExcludedPointsReviewLazy
        access={props.access ?? "analysis"}
        publicDemo={props.publicDemo ?? false}
        userId={"userId" in props ? props.userId : "user-1"}
        sale={props.sale ?? EXAMPLE_SALE}
        dateBlocked={false}
        occupancyBlocked={false}
      />
    </LoadBoundary>,
  );
}

/** Laisse le téléchargement (simulé) du module se terminer. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** Ventes que la fiche montre sans bilan : il n'y a plus rien à écarter. */
const PAST_SALE: AuctionSale = { ...EXAMPLE_SALE, sale_date: "2026-08-20T09:30:00+02:00" };
const POSTPONED_SALE: AuctionSale = { ...EXAMPLE_SALE, status: "postponed" };
const CANCELLED_SALE: AuctionSale = { ...EXAMPLE_SALE, status: "cancelled" };

beforeEach(() => {
  // Avant l'audience de l'annonce exemple (15/10/2026) : la vente est à venir.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-01T10:00:00+02:00"));
  mocks.profile.mockReturnValue(loaded(["occupied", "asbestos"]));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ExcludedPointsReviewLazy", () => {
  it("compte Analyse avec des points enregistrés : le bilan reçoit ces points", async () => {
    await renderReview();
    expect(await screen.findByText("bilan : occupied,asbestos")).toBeTruthy();
    expect(mocks.profile).toHaveBeenCalledWith("user-1");
  });

  it("compte Analyse : le module du bilan se télécharge pendant la lecture du profil", async () => {
    mocks.profile.mockReturnValue({ ...loaded(null), loading: true });
    const { container } = await renderReview();
    await settle();
    expect(mocks.reviewModule).toHaveBeenCalledOnce();
    expect(container.innerHTML).toBe("");
  });

  it("module du bilan non téléchargé : rien pour ce bloc, la fiche reste affichée", async () => {
    mocks.reviewModule.mockImplementation(() => {
      throw new Error("Loading chunk failed");
    });
    const { container } = await renderReview();
    await settle();
    expect(container.innerHTML).toBe("");
  });

  it.each<[string, () => void, Parameters<typeof renderReview>[0]]>([
    ["aucun point enregistré", () => mocks.profile.mockReturnValue(loaded([])), {}],
    ["aucun profil", () => mocks.profile.mockReturnValue(loaded(null)), {}],
    ["lecture du profil en échec", () => mocks.profile.mockReturnValue(loaded(null, true)), {}],
    ["compte Découverte", () => {}, { access: "discovery" }],
    ["vente débloquée sans l'offre Analyse", () => {}, { access: "unlocked" }],
    ["annonce exemple", () => {}, { publicDemo: true }],
    ["sans compte", () => {}, { userId: undefined }],
    ["vente passée", () => {}, { sale: PAST_SALE }],
    ["vente reportée", () => {}, { sale: POSTPONED_SALE }],
    ["vente annulée", () => {}, { sale: CANCELLED_SALE }],
  ])("%s : rien", async (_case, arrange, props) => {
    arrange();
    const { container } = await renderReview(props);
    await settle();
    expect(container.innerHTML).toBe("");
  });

  it.each<[string, Parameters<typeof renderReview>[0]]>([
    ["compte Découverte", { access: "discovery" }],
    ["annonce exemple", { publicDemo: true }],
    ["sans compte", { userId: undefined }],
    ["vente passée", { sale: PAST_SALE }],
    ["vente reportée", { sale: POSTPONED_SALE }],
    ["vente annulée", { sale: CANCELLED_SALE }],
  ])("%s : le module du bilan n'est pas téléchargé", async (_case, props) => {
    await renderReview(props);
    await settle();
    expect(mocks.reviewModule).not.toHaveBeenCalled();
  });
});

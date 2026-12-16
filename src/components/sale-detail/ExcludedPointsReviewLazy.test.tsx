// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { SaleAccessMode } from "@/lib/query-keys";

const mocks = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock("@/hooks/use-investor-profile", () => ({ useInvestorProfile: mocks.profile }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function Review({ points }: { points: string[] }) {
      return <section>bilan : {points.join(",")}</section>;
    },
}));

import { ExcludedPointsReviewLazy } from "./ExcludedPointsReviewLazy";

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

function renderReview(
  props: { access?: SaleAccessMode; publicDemo?: boolean; userId?: string } = {},
) {
  return render(
    <ExcludedPointsReviewLazy
      access={props.access ?? "analysis"}
      publicDemo={props.publicDemo ?? false}
      userId={"userId" in props ? props.userId : "user-1"}
      sale={EXAMPLE_SALE}
      dateBlocked={false}
    />,
  );
}

beforeEach(() => mocks.profile.mockReturnValue(loaded(["occupied", "asbestos"])));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExcludedPointsReviewLazy", () => {
  it("compte Analyse avec des points enregistrés : le bilan reçoit ces points", () => {
    renderReview();
    expect(screen.getByText("bilan : occupied,asbestos")).toBeTruthy();
    expect(mocks.profile).toHaveBeenCalledWith("user-1");
  });

  it.each<[string, () => void, Parameters<typeof renderReview>[0]]>([
    ["aucun point enregistré", () => mocks.profile.mockReturnValue(loaded([])), {}],
    ["aucun profil", () => mocks.profile.mockReturnValue(loaded(null)), {}],
    ["lecture du profil en échec", () => mocks.profile.mockReturnValue(loaded(null, true)), {}],
    ["compte Découverte", () => {}, { access: "discovery" }],
    ["vente débloquée sans l'offre Analyse", () => {}, { access: "unlocked" }],
    ["annonce exemple", () => {}, { publicDemo: true }],
    ["sans compte", () => {}, { userId: undefined }],
  ])("%s : rien", (_case, arrange, props) => {
    arrange();
    const { container } = renderReview(props);
    expect(container.innerHTML).toBe("");
  });
});

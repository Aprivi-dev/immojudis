// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { SALE_DETAIL_PARTS, sectionForAnchor, type SaleDetailPart } from "./sale-detail-anchors";
import { useSaleDetailAnchors } from "./use-sale-detail-anchors";

/** Les blocs où mène `#budget` selon l'offre (`budgetTarget`) ; `#budget` lui-même n'existe pas. */
let scrolled: Record<"summary" | "calculation", Mock<HTMLElement["scrollIntoView"]>>;

beforeEach(() => {
  scrolled = {
    summary: vi.fn<HTMLElement["scrollIntoView"]>(),
    calculation: vi.fn<HTMLElement["scrollIntoView"]>(),
  };
  for (const [id, scrollIntoView] of Object.entries(scrolled)) {
    const block = document.createElement("div");
    block.id = id;
    block.scrollIntoView = scrollIntoView;
    document.body.append(block);
  }
  window.history.replaceState(null, "", "/sales/sale-1#budget");
});

afterEach(() => {
  // Un geste du lecteur libère l'ancre laissée en attente par le test.
  fireEvent.pointerDown(window);
  cleanup();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderAnchors(budgetTarget: string) {
  return renderHook((props) => useSaleDetailAnchors(props), {
    initialProps: { statisticsAvailable: false, budgetTarget },
  });
}

describe("useSaleDetailAnchors : seule une visite d'ancre mène à l'ancre", () => {
  it("arrivée sur la fiche avec une ancre : on y va", () => {
    renderAnchors("summary");
    expect(scrolled.summary).toHaveBeenCalledWith({ block: "start" });
  });

  it("le bloc visé change pendant l'arrivée (plafond ouvert après coup) : on suit la nouvelle cible", () => {
    const view = renderAnchors("summary");
    view.rerender({ statisticsAvailable: false, budgetTarget: "calculation" });
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("le bloc visé change après un geste du lecteur : la fiche ne le ramène pas", () => {
    const view = renderAnchors("summary");
    fireEvent.wheel(window);
    view.rerender({ statisticsAvailable: false, budgetTarget: "calculation" });
    view.rerender({ statisticsAvailable: true, budgetTarget: "calculation" });
    expect(scrolled.calculation).not.toHaveBeenCalled();
    expect(scrolled.summary).toHaveBeenCalledTimes(1);
  });

  it("le même bloc visé, d'autres valeurs : rien ne bouge", () => {
    const view = renderAnchors("summary");
    view.rerender({ statisticsAvailable: true, budgetTarget: "summary" });
    expect(scrolled.summary).toHaveBeenCalledTimes(1);
  });

  it("une nouvelle ancre dans l'adresse (`hashchange`) est une visite, même après un geste", () => {
    renderAnchors("summary");
    fireEvent.wheel(window);
    act(() => {
      window.history.replaceState(null, "", "/sales/sale-1#calculation");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("un lien interne de la fiche (`goToAnchor`) est une visite, même après un geste", () => {
    const view = renderAnchors("summary");
    fireEvent.wheel(window);
    act(() => view.result.current.goToAnchor("budget"));
    expect(scrolled.summary).toHaveBeenCalledTimes(2);
  });
});

describe("useSaleDetailAnchors : la page servie, lue avant que la fiche ne réponde", () => {
  /** `#calculation` est à 2 000 px du haut de la page. */
  const ANCHOR_TOP = 2000;
  /** Ce qu'ajoute au-dessus d'elle, une fois monté, le contenu des blocs qu'elle fait charger. */
  let lateContent = 0;
  let shift = 0;
  beforeEach(() => {
    lateContent = shift = 0;
  });

  function Page() {
    const { goToAnchor, forced } = useSaleDetailAnchors({
      statisticsAvailable: false,
      budgetTarget: "calculation",
    });
    if (forced(sectionForAnchor("calculation")!)) shift = lateContent;
    return <button onClick={() => goToAnchor("calculation")}>Voir le calcul</button>;
  }

  /** La page servie avec son ancre, le lecteur à `scrollY` quand la fiche se met à répondre. */
  function hydrateAt(scrollY: number, address = "/annonce-exemple#calculation") {
    window.history.replaceState(null, "", address);
    vi.spyOn(window, "scrollY", "get").mockReturnValue(scrollY);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(10_000);
    const block = document.getElementById("calculation")!;
    block.getBoundingClientRect = () => ({ top: ANCHOR_TOP + shift - scrollY }) as DOMRect;
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(<Page />);
    return render(<Page />, { container, hydrate: true });
  }

  it("le lecteur est parti lire ailleurs : la fiche le laisse où il est", () => {
    hydrateAt(5000);
    expect(scrolled.calculation).not.toHaveBeenCalled();
  });

  it.each([
    ["encore en haut de la page", 0],
    ["à l'ancre, où le navigateur l'a mené", ANCHOR_TOP],
  ])("le lecteur est %s : la fiche mène à l'ancre", (_place, scrollY) => {
    hydrateAt(scrollY);
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("les blocs montés à l'arrivée déplacent la page : ce n'est pas le lecteur qui est parti", () => {
    lateContent = 500;
    hydrateAt(ANCHOR_TOP);
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("un lien de la fiche mène à l'ancre, même loin d'elle", () => {
    const view = hydrateAt(5000, "/annonce-exemple");
    fireEvent.click(view.getByRole("button"));
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("une fiche montée après coup (vente débloquée) mène à l'ancre, où que soit le lecteur", () => {
    window.history.replaceState(null, "", "/sales/sale-1#calculation");
    vi.spyOn(window, "scrollY", "get").mockReturnValue(5000);
    renderAnchors("calculation");
    expect(scrolled.calculation).toHaveBeenCalledWith({ block: "start" });
  });
});

/**
 * Les parties dans la page, à une hauteur donnée de l'écran (jsdom ne met rien en page), et
 * `IntersectionObserver` simulé : la fonction rendue place le lecteur sur une partie.
 */
function readParts() {
  let report = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: () => void) {
        report = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const parts = SALE_DETAIL_PARTS.map(({ id }) => {
    const part = document.createElement("section");
    part.id = id;
    document.body.append(part);
    return part;
  });
  return (id: SaleDetailPart) => {
    const read = parts.findIndex((part) => part.id === id);
    parts.forEach((part, index) => {
      part.getBoundingClientRect = () => ({ top: (index - read) * 2000 }) as DOMRect;
    });
    act(() => report());
  };
}

describe("useSaleDetailAnchors : la partie lue", () => {
  it("suit le défilement, dans les deux sens, même d'un bout à l'autre de la page", () => {
    const read = readParts();
    window.history.replaceState(null, "", "/sales/sale-1");
    const view = renderAnchors("summary");
    expect(view.result.current.activePart).toBe("points-a-verifier");

    for (const part of ["dossier", "demarches", "points-a-verifier", "bien"] as const) {
      read(part);
      expect(view.result.current.activePart).toBe(part);
    }
  });

  it("l'ancre restée dans l'adresse n'écrase pas la partie lue", () => {
    const read = readParts();
    window.history.replaceState(null, "", "/sales/sale-1#travaux");
    const view = renderAnchors("summary");
    read("demarches");

    // Le plafond s'ouvre après coup, les statistiques aussi : ce n'est pas une visite d'ancre.
    view.rerender({ statisticsAvailable: false, budgetTarget: "calculation" });
    view.rerender({ statisticsAvailable: true, budgetTarget: "calculation" });
    expect(view.result.current.activePart).toBe("demarches");
  });
});

describe("useSaleDetailAnchors : les blocs qu'une ancre fait charger", () => {
  it("celui de l'adresse, puis celui de chaque nouvelle ancre, et eux seuls", () => {
    window.history.replaceState(null, "", "/sales/sale-1#travaux");
    const view = renderAnchors("summary");
    expect(view.result.current.forced("works")).toBe(true);
    expect(view.result.current.forced("financing")).toBe(false);

    act(() => view.result.current.goToAnchor("pieces"));
    expect(window.location.hash).toBe("#pieces");
    expect(view.result.current.forced("pieces")).toBe(true);
    // Un bloc chargé le reste : le lecteur y retrouve sa saisie.
    expect(view.result.current.forced("works")).toBe(true);
  });

  it("aucun pour une ancre hors du dossier (`#debloquer`)", () => {
    window.history.replaceState(null, "", "/sales/sale-1#debloquer");
    const view = renderAnchors("summary");
    for (const { id } of SALE_DETAIL_PARTS) expect(view.result.current.forced(id)).toBe(false);
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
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

/**
 * `IntersectionObserver` simulé (jsdom n'en a pas) : la fonction rendue dit que le lecteur lit la
 * section, comme quand elle traverse la bande que suit `useSectionSpy`.
 */
function readSections() {
  let report: (section: Element) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Array<Partial<IntersectionObserverEntry>>) => void) {
        report = (section) => callback([{ target: section, isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  return (section: Element) => act(() => report(section));
}

describe("useSaleDetailAnchors : l'étape affichée", () => {
  it("suit l'ancre de l'adresse, et revient à la première étape sur une adresse sans ancre", () => {
    window.history.replaceState(null, "", "/sales/sale-1#travaux");
    const view = renderAnchors("summary");
    expect(view.result.current.activeStep).toBe("prix");

    act(() => {
      window.history.pushState(null, "", "/sales/sale-1#calendrier-liberation");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(view.result.current.activeStep).toBe("demarches");

    // Retour arrière jusqu'à l'entrée d'arrivée, sans ancre.
    act(() => {
      window.history.replaceState(null, "", "/sales/sale-1");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(view.result.current.activeStep).toBe("bien");
  });

  it("suit la section lue au défilement, et l'étape qui la contient", () => {
    const read = readSections();
    for (const id of ["bien", "marche", "pieces"]) {
      const section = document.createElement("section");
      section.id = id;
      document.body.append(section);
    }
    window.history.replaceState(null, "", "/sales/sale-1");
    const view = renderAnchors("summary");
    expect(view.result.current.activeStep).toBe("bien");

    read(document.getElementById("marche")!);
    expect(view.result.current.activeSection).toBe("marche");
    expect(view.result.current.activeStep).toBe("prix");

    read(document.getElementById("pieces")!);
    expect(view.result.current.activeSection).toBe("pieces");
    expect(view.result.current.activeStep).toBe("pieces");
  });

  it("l'ancre restée dans l'adresse n'écrase pas l'étape suivie au défilement (bureau)", () => {
    const read = readSections();
    const pieces = document.createElement("section");
    pieces.id = "pieces";
    document.body.append(pieces);
    window.history.replaceState(null, "", "/sales/sale-1#travaux");
    const view = renderAnchors("summary");
    expect(view.result.current.activeStep).toBe("prix");

    // Le lecteur descend jusqu'aux pièces ; `#travaux` reste dans l'adresse.
    read(pieces);
    expect(view.result.current.activeStep).toBe("pieces");

    // Le plafond s'ouvre après coup, les statistiques aussi : ce n'est pas une visite d'ancre.
    view.rerender({ statisticsAvailable: false, budgetTarget: "calculation" });
    view.rerender({ statisticsAvailable: true, budgetTarget: "calculation" });
    expect(view.result.current.activeStep).toBe("pieces");
  });

  it("retour arrière à l'adresse sans ancre : première étape, puis la position quittée", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.spyOn(window, "scrollY", "get").mockReturnValue(1234);
    // L'état que Next garde dans l'entrée d'historique.
    window.history.replaceState({ __NA: true, tree: "arbre" }, "", "/sales/sale-1");
    const view = renderAnchors("summary");
    act(() => view.result.current.goToAnchor("pieces"));
    expect(view.result.current.activeStep).toBe("pieces");
    expect(view.result.current.activeSection).toBe("pieces");

    window.history.back();
    await waitFor(() => expect(view.result.current.activeStep).toBe("bien"));
    expect(window.location.hash).toBe("");
    // L'état de Next est gardé à côté de la position.
    expect(window.history.state).toEqual({ __NA: true, tree: "arbre", saleDetailScrollY: 1234 });
    expect(view.result.current.activeSection).toBe("bien");
    expect(scrollTo).toHaveBeenCalledWith(0, 1234);
  });

  it("une ancre hors des étapes (`#debloquer`) ne change pas l'étape", () => {
    const card = document.createElement("section");
    card.id = "debloquer";
    document.body.append(card);
    window.history.replaceState(null, "", "/sales/sale-1#pieces");
    const view = renderAnchors("summary");
    expect(view.result.current.activeStep).toBe("pieces");

    act(() => view.result.current.goToAnchor("debloquer"));
    expect(view.result.current.activeStep).toBe("pieces");
  });
});

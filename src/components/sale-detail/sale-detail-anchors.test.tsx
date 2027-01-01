// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  keepAnchorAfterLateContent,
  partLabel,
  retargetPendingAnchor,
  revealAnchor,
  SALE_DETAIL_PARTS,
  sectionForAnchor,
} from "./sale-detail-anchors";

/**
 * jsdom ne met rien en page et ne fait pas défiler : la position de défilement, la place de la
 * cible dans la page et le défilement de `scrollIntoView` sont simulés ici.
 */
let scrollY = 0;
let targetTop = 2000;
/** `scrollIntoView` instantané (la page arrive tout de suite) ou animé (elle y arrive ensuite). */
let instantScroll = true;
let target: HTMLElement;
let scrollIntoView: Mock<HTMLElement["scrollIntoView"]>;
/** Le rappel des zones observées : le navigateur l'appelle quand leur taille change. */
let resized: Array<() => void>;
let disconnect: ReturnType<typeof vi.fn>;

function scrollTo(position: number) {
  scrollY = position;
  window.dispatchEvent(new Event("scroll"));
}

/** Un bloc chargé à la demande arrive au-dessus de la cible et la repousse de `height` px. */
function lateContentAbove(height: number) {
  targetTop += height;
  resized.forEach((callback) => callback());
}

beforeEach(() => {
  scrollY = 0;
  targetTop = 2000;
  instantScroll = true;
  resized = [];
  disconnect = vi.fn();
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => scrollY });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => 10_000,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        resized.push(this.callback);
      }
      disconnect = disconnect;
    },
  );
  window.history.replaceState(null, "", "/sales/sale-1#mon-dossier");
  target = document.createElement("div");
  target.id = "mon-dossier";
  target.getBoundingClientRect = () => ({ top: targetTop - scrollY }) as DOMRect;
  scrollIntoView = vi.fn<HTMLElement["scrollIntoView"]>(() => {
    if (instantScroll) scrollY = targetTop;
  });
  target.scrollIntoView = scrollIntoView;
  document.body.append(target);
  // Le bloc chargé à la demande, posé au-dessus de la cible.
  keepAnchorAfterLateContent(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  // Un geste du lecteur libère l'ancre laissée en attente par le test.
  fireEvent.pointerDown(window);
  cleanup();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("l'ancre en attente : la fiche y revient tant que le lecteur ne lit pas ailleurs", () => {
  it("un bloc arrivé au-dessus repousse la cible : on y revient", () => {
    revealAnchor("mon-dossier", "summary");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("notre propre retour à l'ancre émet des « scroll » : ils ne la libèrent pas", () => {
    revealAnchor("mon-dossier", "summary");
    window.dispatchEvent(new Event("scroll"));
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("notre retour animé passe par des positions intermédiaires : il ne la libère pas", () => {
    instantScroll = false;
    revealAnchor("mon-dossier", "summary");
    scrollTo(600);
    scrollTo(1500);
    scrollTo(2000);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("le navigateur compense un contenu inséré au-dessus : l'ancre reste tenue", () => {
    revealAnchor("mon-dossier", "summary");
    // Le contenu et la position de défilement bougent ensemble : la cible n'a pas quitté l'écran.
    targetTop += 250;
    scrollTo(scrollY + 250);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });
});

describe("l'ancre en attente est libérée", () => {
  it("par un geste du lecteur", () => {
    revealAnchor("mon-dossier", "summary");
    fireEvent.keyDown(window, { key: "PageDown" });
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("quand le lecteur fait défiler la page sans geste vu (barre de défilement)", () => {
    revealAnchor("mon-dossier", "summary");
    scrollTo(1200);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("quand le lecteur repart pendant notre retour animé", () => {
    instantScroll = false;
    revealAnchor("mon-dossier", "summary");
    scrollTo(1500);
    scrollTo(900);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("dix secondes après l'arrivée sur l'ancre, geste ou non", () => {
    vi.useFakeTimers();
    revealAnchor("mon-dossier", "summary");
    vi.advanceTimersByTime(9_000);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1_000);
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("quand la page est masquée (autre onglet)", () => {
    revealAnchor("mon-dossier", "summary");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("quand l'ancre de l'adresse change", () => {
    revealAnchor("mon-dossier", "summary");
    window.history.replaceState(null, "", "/sales/sale-1#prix");
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("quand la page change, même avec la même ancre", () => {
    revealAnchor("mon-dossier", "summary");
    window.history.replaceState(null, "", "/sales/sale-2#mon-dossier");
    lateContentAbove(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("et tout ce qu'elle écoutait est retiré", () => {
    vi.useFakeTimers();
    const listening = new Map<string, number>();
    for (const source of [window, document]) {
      const add = source.addEventListener.bind(source);
      const remove = source.removeEventListener.bind(source);
      vi.spyOn(source, "addEventListener").mockImplementation((type, listener, options) => {
        listening.set(type, (listening.get(type) ?? 0) + 1);
        add(type, listener, options);
      });
      vi.spyOn(source, "removeEventListener").mockImplementation((type, listener, options) => {
        listening.set(type, (listening.get(type) ?? 0) - 1);
        remove(type, listener, options);
      });
    }
    revealAnchor("mon-dossier", "summary");
    expect([...listening.keys()]).toEqual(
      expect.arrayContaining(["wheel", "keydown", "scroll", "visibilitychange"]),
    );
    expect(vi.getTimerCount()).toBe(1);
    fireEvent.wheel(window);
    expect([...listening.values()].every((count) => count === 0)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("retargetPendingAnchor", () => {
  /** `#budget` n'existe pas pour ce compte : l'ancre mène au bloc du budget, qui dépend de l'offre. */
  function budgetBlocks() {
    window.history.replaceState(null, "", "/sales/sale-1#budget");
    const blocks = ["summary", "calculation"].map((id) => {
      const block = document.createElement("div");
      block.id = id;
      block.getBoundingClientRect = () => ({ top: 1000 - scrollY }) as DOMRect;
      block.scrollIntoView = vi.fn();
      document.body.append(block);
      return block;
    });
    return { summary: blocks[0].scrollIntoView, calculation: blocks[1].scrollIntoView };
  }

  it("l'ancre encore en attente suit sa nouvelle cible", () => {
    const { summary, calculation } = budgetBlocks();
    revealAnchor("budget", "summary");
    expect(summary).toHaveBeenCalledTimes(1);
    retargetPendingAnchor("calculation");
    expect(calculation).toHaveBeenCalledWith({ block: "start" });
  });

  it("rien quand le lecteur l'a quittée", () => {
    const { calculation } = budgetBlocks();
    revealAnchor("budget", "summary");
    fireEvent.wheel(window);
    retargetPendingAnchor("calculation");
    expect(calculation).not.toHaveBeenCalled();
  });
});

describe("keepAnchorAfterLateContent", () => {
  it("le bloc démonté : sa taille n'est plus observée", () => {
    const view = render(<div ref={keepAnchorAfterLateContent} />);
    expect(disconnect).not.toHaveBeenCalled();
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe("les six parties de la fiche", () => {
  it("chaque partie est sa propre ancre", () => {
    expect(SALE_DETAIL_PARTS.map(({ id }) => id)).toEqual([
      "points-a-verifier",
      "parcelle",
      "prix",
      "bien",
      "dossier",
      "demarches",
    ]);
    for (const { id } of SALE_DETAIL_PARTS) expect(sectionForAnchor(id)).toBe(id);
  });

  it("partLabel : la dernière partie porte le nom du rendez-vous de la vente", () => {
    expect(partLabel("points-a-verifier", "tribunal")).toBe("À vérifier");
    expect(partLabel("parcelle", "tribunal")).toBe("La parcelle");
    expect(partLabel("bien", "notary")).toBe("Le bien");
    expect(partLabel("prix", "tribunal")).toBe("Le prix");
    expect(partLabel("dossier", "state")).toBe("Le dossier");
    expect(partLabel("demarches", "tribunal")).toBe("L’audience");
    expect(partLabel("demarches", "notary")).toBe("La séance");
    expect(partLabel("demarches", "state")).toBe("L’échéance");
    expect(partLabel("demarches", "online")).toBe("Les démarches");
    expect(partLabel("demarches", "unknown")).toBe("Les démarches");
  });

  it("sectionForAnchor : le bloc de chaque ancre, anciennes adresses comprises", () => {
    expect(sectionForAnchor("calendrier-liberation")).toBe("demarches");
    expect(sectionForAnchor("liste-visite")).toBe("demarches");
    expect(sectionForAnchor("mon-dossier")).toBe("demarches");
    expect(sectionForAnchor("ecarts-annonce")).toBe("pieces");
    expect(sectionForAnchor("quartier")).toBe("marche");
    expect(sectionForAnchor("urbanisme-risques")).toBe("urbanism");
    expect(sectionForAnchor("la-parcelle")).toBe("parcelle");
    expect(sectionForAnchor("risques-commune")).toBe("risques-commune");
    expect(sectionForAnchor("travaux-financement")).toBe("works");
    expect(sectionForAnchor("financement")).toBe("financing");
    expect(sectionForAnchor("estimation")).toBe("prix");
    expect(sectionForAnchor("stats-adjudications")).toBe("statistiques");
    // Statistiques fermées : leurs ancres ramènent au début du dossier.
    expect(sectionForAnchor("stats-adjudications", false)).toBe("dossier");
    // Hors des parties (carte de déblocage) ou inconnue : la fiche ne la suit pas.
    expect(sectionForAnchor("debloquer")).toBeNull();
    expect(sectionForAnchor("ancre-inconnue")).toBeNull();
  });
});

describe("la cible d'une ancre", () => {
  function block(id: string, parent: HTMLElement = document.body) {
    const element = parent.appendChild(document.createElement("section"));
    element.id = id;
    element.scrollIntoView = vi.fn();
    return element;
  }

  it("dans un bloc replié : il s'ouvre, puis la fiche va à la cible", () => {
    const fold = document.createElement("details");
    document.body.append(fold);
    fold.append(target);
    revealAnchor("mon-dossier", "summary");
    expect(fold.open).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("absente pour ce compte : le bloc qui la contiendrait, sinon le début du dossier", () => {
    const dossier = block("dossier");
    window.history.replaceState(null, "", "/sales/sale-1#ecarts-annonce");
    revealAnchor("ecarts-annonce", "summary");
    expect(dossier.scrollIntoView).toHaveBeenCalledTimes(1);

    const pieces = block("pieces", dossier);
    revealAnchor("ecarts-annonce", "summary");
    expect(pieces.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("inconnue : rien ne bouge", () => {
    const dossier = block("dossier");
    window.history.replaceState(null, "", "/sales/sale-1#ancre-inconnue");
    revealAnchor("ancre-inconnue", "summary");
    expect(dossier.scrollIntoView).not.toHaveBeenCalled();
  });
});

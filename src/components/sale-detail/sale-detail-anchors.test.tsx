// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  hiddenStepOf,
  keepAnchorAfterLateContent,
  keepPendingAnchor,
  retargetPendingAnchor,
  revealAnchor,
  SALE_DETAIL_SECTIONS,
  stepForAnchor,
  stepForSection,
  stepLabel,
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

/**
 * La règle de `SaleDetailLayout.module.css` sous 1024 px, que jsdom ne charge pas : seule l'étape
 * active est affichée. Sans elle, toutes le sont (bureau).
 */
function phoneLayout() {
  const style = document.createElement("style");
  style.dataset.phoneLayout = "";
  style.textContent = "[data-sale-step]:not([data-active]) { display: none; }";
  document.head.append(style);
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
  document.head.querySelectorAll("[data-phone-layout]").forEach((style) => style.remove());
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

describe("les étapes de la fiche", () => {
  it("stepForSection : chaque section est dans son étape", () => {
    expect(SALE_DETAIL_SECTIONS.map((section) => [section.id, stepForSection(section.id)])).toEqual(
      [
        ["bien", "bien"],
        ["prix", "prix"],
        ["pieces", "pieces"],
        ["marche", "prix"],
        ["urbanisme-risques", "bien"],
        ["travaux-financement", "prix"],
        ["demarches", "demarches"],
      ],
    );
  });

  it("stepLabel : la dernière étape porte le nom du rendez-vous de la vente", () => {
    expect(stepLabel("bien", "notary")).toBe("Le bien");
    expect(stepLabel("prix", "tribunal")).toBe("Le prix");
    expect(stepLabel("pieces", "state")).toBe("Les pièces");
    expect(stepLabel("demarches", "tribunal")).toBe("L’audience");
    expect(stepLabel("demarches", "notary")).toBe("La séance");
    expect(stepLabel("demarches", "state")).toBe("L’échéance");
    expect(stepLabel("demarches", "online")).toBe("Démarches");
    expect(stepLabel("demarches", "unknown")).toBe("Démarches");
  });

  describe("stepForAnchor", () => {
    function step(id: string, ...blockIds: string[]) {
      const element = document.createElement("div");
      element.dataset.saleStep = id;
      for (const blockId of blockIds) {
        const block = document.createElement("div");
        block.id = blockId;
        element.append(block);
      }
      document.body.append(element);
    }

    it("un élément de la page : l'étape qui le contient, quelle que soit sa section", () => {
      step("pieces", "un-bloc", "rendez-vous");
      expect(stepForAnchor("un-bloc")).toBe("pieces");
      // L'élément l'emporte sur la section de l'ancre (`#rendez-vous` : démarches).
      expect(stepForAnchor("rendez-vous")).toBe("pieces");
    });

    it("un élément hors des étapes (haut de la fiche) : pas d'étape, rien ne change", () => {
      // Le panneau de droite est hors des étapes : ici, le titre des changements de la vente.
      const changes = document.createElement("h2");
      changes.id = "sale-follow-changes-title";
      document.body.append(changes);
      expect(stepForAnchor("sale-follow-changes-title")).toBeNull();
      const card = document.createElement("section");
      card.id = "debloquer";
      document.body.append(card);
      expect(stepForAnchor("debloquer")).toBeNull();
    });

    it("un élément absent (bloc chargé à la demande) : l'étape de sa section", () => {
      expect(stepForAnchor("calendrier-liberation")).toBe("demarches");
      expect(stepForAnchor("liste-visite")).toBe("demarches");
      expect(stepForAnchor("ecarts-annonce")).toBe("pieces");
      expect(stepForAnchor("quartier")).toBe("prix");
      expect(stepForAnchor("urbanism")).toBe("bien");
      expect(stepForAnchor("stats-adjudications")).toBe("prix");
      // Statistiques fermées : leurs ancres ramènent au début de la fiche.
      expect(stepForAnchor("stats-adjudications", false)).toBe("bien");
      expect(stepForAnchor("ancre-inconnue")).toBeNull();
    });
  });

  it("une cible dans une étape masquée : l'étape s'ouvre, puis la fiche revient à la cible", () => {
    phoneLayout();
    const hidden = document.createElement("div");
    hidden.dataset.saleStep = "demarches";
    hidden.append(target);
    document.body.append(hidden);
    const openStep = vi.fn((_step: string) => hidden.setAttribute("data-active", ""));

    revealAnchor("mon-dossier", "summary", true, { openStep });
    expect(openStep).toHaveBeenCalledWith("demarches");
    expect(scrollIntoView).not.toHaveBeenCalled();

    keepPendingAnchor();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(openStep).toHaveBeenCalledOnce();
  });

  it("« Ma liste pour la visite » dans l'étape masquée des démarches : l'étape s'ouvre", () => {
    phoneLayout();
    window.history.replaceState(null, "", "/sales/sale-1#liste-visite");
    target.id = "liste-visite";
    const hidden = document.createElement("div");
    hidden.dataset.saleStep = "demarches";
    hidden.append(target);
    document.body.append(hidden);
    const openStep = vi.fn((_step: string) => hidden.setAttribute("data-active", ""));

    revealAnchor("liste-visite", "summary", true, { openStep });
    expect(openStep).toHaveBeenCalledWith("demarches");
    keepPendingAnchor();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("une étape affichée mais pas active (bureau) : la fiche va droit à la cible", () => {
    const step = document.createElement("div");
    step.dataset.saleStep = "demarches";
    step.append(target);
    document.body.append(step);
    const openStep = vi.fn();

    revealAnchor("mon-dossier", "summary", true, { openStep });
    expect(openStep).not.toHaveBeenCalled();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  describe("hiddenStepOf : l'étape non affichée qui contient l'élément", () => {
    function steps() {
      const active = document.createElement("div");
      active.dataset.saleStep = "bien";
      active.setAttribute("data-active", "");
      const other = document.createElement("div");
      other.dataset.saleStep = "prix";
      const inActive = active.appendChild(document.createElement("p"));
      const inOther = other.appendChild(document.createElement("p"));
      document.body.append(active, other);
      return { inActive, inOther };
    }

    it("sous 1024 px, les étapes autres que l'active", () => {
      phoneLayout();
      const { inActive, inOther } = steps();
      expect(hiddenStepOf(inOther)).toBe("prix");
      expect(hiddenStepOf(inActive)).toBeNull();
      // Hors des étapes (haut de la fiche) : jamais masqué par elles.
      expect(hiddenStepOf(target)).toBeNull();
    });

    it("sur bureau (toutes les étapes affichées), aucune", () => {
      const { inActive, inOther } = steps();
      expect(hiddenStepOf(inOther)).toBeNull();
      expect(hiddenStepOf(inActive)).toBeNull();
    });
  });

  describe("le focus à l'arrivée (lien d'une étape que l'arrivée masque)", () => {
    /** La cible dans la section des démarches, dans une étape masquée qui s'ouvre à la demande. */
    function hiddenTarget() {
      phoneLayout();
      const step = document.createElement("div");
      step.dataset.saleStep = "demarches";
      const section = step.appendChild(document.createElement("section"));
      section.id = "demarches";
      const title = section.appendChild(document.createElement("h2"));
      title.id = "demarches-title";
      title.tabIndex = -1;
      section.append(target);
      document.body.append(step);
      const openStep = () => step.setAttribute("data-active", "");
      return { title, openStep };
    }

    it("la cible atteinte prend le focus, sans défilement de plus", () => {
      const { openStep } = hiddenTarget();
      const focus = vi.spyOn(target, "focus");
      revealAnchor("mon-dossier", "summary", true, { openStep, focusTarget: true });
      // L'étape n'est pas encore affichée : le focus attend la cible.
      expect(focus).not.toHaveBeenCalled();

      keepPendingAnchor();
      expect(target.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(target);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    it("une cible qui ne prend pas le focus le laisse au titre de sa section", () => {
      const { title, openStep } = hiddenTarget();
      target.focus = () => {};
      revealAnchor("mon-dossier", "summary", true, { openStep, focusTarget: true });
      keepPendingAnchor();
      expect(document.activeElement).toBe(title);
    });

    it("sans changement d'étape dû au lien : le focus ne bouge pas", () => {
      const { openStep } = hiddenTarget();
      revealAnchor("mon-dossier", "summary", true, { openStep });
      keepPendingAnchor();
      expect(scrollIntoView).toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
      expect(target.hasAttribute("tabindex")).toBe(false);
    });
  });
});

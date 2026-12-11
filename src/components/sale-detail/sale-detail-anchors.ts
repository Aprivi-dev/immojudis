import { saleEventKind } from "@/lib/sale-procedure-labels";
import type { SaleVenueType } from "@/lib/types";

/**
 * Les sept sections de la fiche, rangées en quatre étapes (barre d'étapes collante), et le chemin des
 * ancres vers elles : les ancres de section, celles des anciens onglets (`#estimation`, `#travaux`…)
 * et celles des blocs (`#calculation`, `#urbanism`, `#rendez-vous`…) mènent toutes à la bonne section.
 */
export type SaleDetailSection =
  | "bien"
  | "prix"
  | "marche"
  | "urbanisme-risques"
  | "travaux-financement"
  | "pieces"
  | "demarches";

export const SALE_DETAIL_SECTIONS: ReadonlyArray<{
  id: SaleDetailSection;
  label: string;
  /** La question à laquelle la section répond, dite sous son titre. */
  question: string;
}> = [
  {
    id: "bien",
    label: "Le bien",
    question: "Qu’est-ce qui est vendu, et qu’en sait-on ?",
  },
  {
    id: "prix",
    label: "Prix et plafond",
    question: "Quel prix ne pas dépasser ?",
  },
  {
    id: "pieces",
    label: "Pièces du dossier",
    question: "Que disent les pièces, et lesquelles manquent ?",
  },
  {
    id: "marche",
    label: "Marché et comparables",
    question: "Que vaut ce bien sur son marché ?",
  },
  {
    id: "urbanisme-risques",
    label: "Urbanisme et risques",
    question: "Quelles contraintes pèsent sur le terrain ?",
  },
  {
    id: "travaux-financement",
    label: "Travaux et financement",
    question: "Combien prévoir en plus du prix ?",
  },
  {
    id: "demarches",
    label: "Démarches",
    question: "Que faire, et avant quelle date ?",
  },
];

/**
 * Les quatre étapes de la fiche. Sous 1024 px, une seule est affichée à la fois ; au-delà, toutes se
 * suivent. L'id d'une étape est celui de la section qui l'ouvre : les liens vers cette section
 * (`#prix`…) mènent au début de l'étape.
 */
export type SaleDetailStepId = "bien" | "prix" | "pieces" | "demarches";

export const SALE_DETAIL_STEPS: ReadonlyArray<{
  id: SaleDetailStepId;
  number: string;
  /** Libellé de la barre d'étapes ; celui des démarches dépend du lieu de la vente (`stepLabel`). */
  label: string;
  /** Les sections de l'étape, dans l'ordre de la page ; la première ouvre l'étape. */
  sections: readonly [SaleDetailStepId, ...SaleDetailSection[]];
}> = [
  { id: "bien", number: "01", label: "Le bien", sections: ["bien", "urbanisme-risques"] },
  {
    id: "prix",
    number: "02",
    label: "Le prix",
    sections: ["prix", "marche", "travaux-financement"],
  },
  { id: "pieces", number: "03", label: "Les pièces", sections: ["pieces"] },
  { id: "demarches", number: "04", label: "Démarches", sections: ["demarches"] },
];

const SALE_EVENT_STEP_LABELS = {
  audience: "L’audience",
  seance: "La séance",
  echeance: "L’échéance",
} as const;

/** L'id du titre d'une section (`DetailSection`), que la fiche fait prendre au focus. */
export function sectionTitleId(section: SaleDetailSection): string {
  return `${section}-title`;
}

/** L'étape d'une section. */
export function stepForSection(section: SaleDetailSection): SaleDetailStepId {
  return SALE_DETAIL_STEPS.find((step) => step.sections.includes(section))!.id;
}

/**
 * Le libellé d'une étape dans la barre. Les démarches portent le nom du rendez-vous de la vente
 * (« L'audience », « La séance », « L'échéance ») ; sans rendez-vous connu, « Démarches ».
 */
export function stepLabel(step: SaleDetailStepId, venueType: SaleVenueType): string {
  const eventKind = step === "demarches" ? saleEventKind(venueType) : null;
  return eventKind
    ? SALE_EVENT_STEP_LABELS[eventKind]
    : SALE_DETAIL_STEPS.find((item) => item.id === step)!.label;
}

/** Section « Pièces du dossier » : cible du lien « Où consulter le cahier » des mentions de l'avocat. */
export const SALE_DETAIL_PIECES_HREF = `#${"pieces" satisfies SaleDetailSection}`;

/** « Ma liste pour la visite » (`VisitChecklist`), dans les démarches. */
export const VISIT_CHECKLIST_ID = "liste-visite";
/** Cible du lien « Ma liste pour la visite » de la ligne visite de la liste des étapes. */
export const VISIT_CHECKLIST_HREF = `#${VISIT_CHECKLIST_ID}`;

export type LegacyDetail =
  | "market"
  | "budget"
  | "participation"
  | "documents"
  | "tribunal-perspective";

const STATISTICS_ANCHORS = [
  "statistiques",
  "tribunal-history",
  "stats-overview",
  "stats-ventes",
  "stats-chiffres",
  "stats-adjudications",
  "stats-calendrier",
  "stats-avocats",
  "stats-communes",
  "stats-methode",
];

/**
 * Les ancres de chaque section. Celles des sections de la fiche publique (`#le-bien`, `#analyse`,
 * `#marche-local`, `#pieces-et-verifications`, `#la-vente`) mènent à leur pendant.
 */
const SECTION_ANCHORS: Record<SaleDetailSection, readonly string[]> = {
  bien: [
    "bien",
    // Ancien onglet Aperçu et ses blocs.
    "apercu",
    "description-ia",
    "localisation",
    "caracteristiques",
    "risks",
    "points-a-verifier",
    // Bloc « Pourquoi cette pépite ».
    "pepite",
    "le-bien",
  ],
  prix: [
    "prix",
    "estimation",
    "budget",
    "budget-analysis",
    "summary",
    "calculation",
    "why-this-ceiling",
    "tribunal-perspective",
    "scenarios",
    "historique",
    "analyse",
  ],
  marche: ["marche", "market", "quartier", "marche-local"],
  "urbanisme-risques": ["urbanisme-risques", "urbanism"],
  "travaux-financement": ["travaux-financement", "travaux", "works", "financement", "financing"],
  pieces: [
    "pieces",
    "documents",
    "lecture-pieces",
    "ecarts-annonce",
    "questions-dossier",
    "pieces-et-verifications",
  ],
  demarches: [
    "demarches",
    "rendez-vous",
    "participation",
    "lawyer",
    "sale-timeline",
    VISIT_CHECKLIST_ID,
    "calendrier-liberation",
    "tenue-de-la-vente",
    "frais-prealables",
    "questions-avocat",
    // « Mon dossier » d'un compte connecté, chargé à la demande.
    "mon-dossier",
    "rapport",
    "la-vente",
  ],
};

export function legacyDetailForAnchor(anchor: string, budgetTarget: string): LegacyDetail | null {
  if (["budget", "budget-analysis", "calculation"].includes(anchor)) {
    return budgetTarget === "budget" ? "budget" : null;
  }
  if (["market", "participation", "documents", "tribunal-perspective"].includes(anchor)) {
    return anchor as LegacyDetail;
  }
  return null;
}

/**
 * La section d'une ancre connue, `null` pour une ancre hors des sections (la carte de déblocage…).
 * Les statistiques du tribunal restent fermées tant que leur drapeau l'est : leurs ancres ramènent
 * alors en haut de la fiche.
 */
export function sectionForAnchor(anchor: string, allowStatistics = true): SaleDetailSection | null {
  if (STATISTICS_ANCHORS.includes(anchor)) return allowStatistics ? "marche" : "bien";
  for (const section of SALE_DETAIL_SECTIONS) {
    if (SECTION_ANCHORS[section.id].includes(anchor)) return section.id;
  }
  return null;
}

/**
 * L'étape où mène une ancre. Un élément de la page est dans l'étape qui le contient, et hors des
 * étapes (haut de la fiche, carte de déblocage) il n'en change pas : `null`. Un bloc pas encore
 * chargé suit sa section, `null` si elle n'est pas connue.
 */
export function stepForAnchor(anchor: string, allowStatistics = true): SaleDetailStepId | null {
  const element = document.getElementById(anchor);
  if (element) return stepOf(element);
  const section = sectionForAnchor(anchor, allowStatistics);
  return section ? stepForSection(section) : null;
}

/** L'élément de l'étape (`SaleDetailStep` de la mise en page) qui contient `element`. */
function stepElementOf(element: Element) {
  return element.closest<HTMLElement>("[data-sale-step]");
}

/** L'étape qui contient l'élément, `null` hors des étapes. */
export function stepOf(element: Element): SaleDetailStepId | null {
  return (stepElementOf(element)?.dataset.saleStep as SaleDetailStepId | undefined) ?? null;
}

/**
 * L'étape non affichée qui contient l'élément : sous 1024 px, toute étape autre que l'active ; sur
 * bureau et à l'impression, aucune. Lue sur l'affichage réel de l'étape, pas sur l'étape active. Le
 * `display` calculé plutôt que `getClientRects()` : jsdom, sans mise en page, n'a jamais de boîte.
 */
export function hiddenStepOf(element: Element): SaleDetailStepId | null {
  const step = stepElementOf(element);
  return step && getComputedStyle(step).display === "none" ? stepOf(step) : null;
}

/**
 * La cible d'une ancre : son bloc ; un bloc qui n'existe pas pour ce compte (ou n'est pas encore
 * chargé) mène au bloc le plus proche, sinon au début de sa section.
 */
function anchorTarget(anchor: string, budgetTarget: string, allowStatistics: boolean) {
  const fallback = ["budget", "budget-analysis", "calculation"].includes(anchor)
    ? budgetTarget
    : anchor === "professional-pilot"
      ? "mon-dossier"
      : ["tribunal-perspective", "why-this-ceiling"].includes(anchor)
        ? "summary"
        : STATISTICS_ANCHORS.includes(anchor)
          ? // Le pli des statistiques, que la fiche ouvre avant leur chargement.
            "statistiques"
          : null;
  const section = sectionForAnchor(anchor, allowStatistics);
  return (
    document.getElementById(anchor) ??
    (fallback ? document.getElementById(fallback) : null) ??
    (section ? document.getElementById(section) : null)
  );
}

/** Ce que fait le lecteur pour lire ailleurs : dès l'un de ces gestes, l'ancre n'est plus tenue. */
const READER_GESTURES = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

/**
 * Durée au-delà de laquelle l'ancre n'est plus tenue, geste ou non. Les blocs chargés à la demande
 * arrivent en quelques secondes ; passé ce délai, le lecteur peut lire ailleurs sans qu'aucun geste
 * ne l'ait dit (barre de défilement, lecteur d'écran), et un changement de taille tardif ne doit
 * plus le ramener à l'ancre.
 */
const PENDING_ANCHOR_MS = 10_000;

/**
 * Écart de défilement (px) qui dit que le lecteur a quitté la place où la fiche l'a mené, sans
 * geste vu (barre de défilement, lecteur d'écran) : assez large pour les arrondis du navigateur.
 */
const READER_SCROLL_PX = 64;

/**
 * L'ancre en attente : celle où la fiche vient de mener, tenue jusqu'au premier geste du lecteur.
 * Les blocs chargés à la demande (« Mon dossier », ceux des démarches, les questions pour l'avocat)
 * arrivent après la navigation : au-dessus de la cible, ils la repoussent hors de l'écran, et le
 * navigateur ne compense pas (ce qu'il garde en haut de l'écran est au-dessus d'eux) ; cible
 * eux-mêmes, ils n'existaient pas quand il a cherché l'ancre.
 * Une seule à la fois, comme l'adresse dont elle vient.
 */
let pendingAnchor: {
  anchor: string;
  /** La page de l'ancre : une autre page n'a plus rien à y faire. */
  pathname: string;
  budgetTarget: string;
  allowStatistics: boolean;
  /** La cible atteinte en dernier et sa place dans la page : ce qui dit qu'elle a bougé depuis. */
  reached: HTMLElement | null;
  top: number;
  /** La position de défilement à l'arrivée, tant qu'aucune cible n'a été atteinte. */
  arrival: number;
  /** Affiche l'étape masquée qui contient la cible (téléphone) ; la fiche revient ensuite à la cible. */
  openStep: (step: SaleDetailStepId) => void;
  /** La cible atteinte prend le focus (voir `focusReachedTarget`). */
  focusTarget: boolean;
  /**
   * Le plus petit écart vu entre le défilement et la place où l'ancre mène. Notre propre retour à
   * l'ancre, même animé, ne fait que le réduire ; le lecteur qui part l'agrandit.
   */
  nearest: number;
  timeout: ReturnType<typeof setTimeout>;
} | null = null;

function pageTop(element: HTMLElement) {
  return element.getBoundingClientRect().top + window.scrollY;
}

/**
 * La position de défilement où `scrollIntoView({ block: "start" })` mène la cible : en haut de
 * l'écran, sous ses marges de défilement, sans dépasser le bas de la page. Recalculée à chaque fois :
 * un contenu inséré au-dessus déplace la cible et cette place avec elle.
 */
function scrollDestination(target: HTMLElement) {
  const root = document.documentElement;
  const offset =
    (parseFloat(getComputedStyle(target).scrollMarginTop) || 0) +
    (parseFloat(getComputedStyle(root).scrollPaddingTop) || 0);
  const bottom = Math.max(root.scrollHeight - window.innerHeight, 0);
  return Math.min(Math.max(pageTop(target) - offset, 0), bottom);
}

function releasePendingAnchor() {
  if (!pendingAnchor) return;
  clearTimeout(pendingAnchor.timeout);
  pendingAnchor = null;
  for (const gesture of READER_GESTURES) {
    window.removeEventListener(gesture, releasePendingAnchor, true);
  }
  window.removeEventListener("scroll", releaseWhenReaderScrolls);
  document.removeEventListener("visibilitychange", releaseWhenHidden);
}

/**
 * Le focus va à la cible atteinte, sans défilement : le lien suivi était dans une étape que
 * l'arrivée a masquée, et le focus serait retombé sur la page. Une cible qui ne peut pas le prendre
 * le laisse au titre de sa section.
 */
function focusReachedTarget(target: HTMLElement) {
  if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  if (document.activeElement === target) return;
  const section = SALE_DETAIL_SECTIONS.find((item) =>
    document.getElementById(item.id)?.contains(target),
  );
  if (section) document.getElementById(sectionTitleId(section.id))?.focus({ preventScroll: true });
}

/** Page masquée (autre onglet, autre application) : le lecteur a quitté la fiche. */
function releaseWhenHidden() {
  if (document.visibilityState === "hidden") releasePendingAnchor();
}

/**
 * Un défilement qui s'écarte nettement de la place où la fiche a mené le lecteur vient de lui :
 * l'ancre n'est plus tenue. Le nôtre, qui s'en rapproche, ne la libère pas.
 */
function releaseWhenReaderScrolls() {
  if (!pendingAnchor) return;
  const place = pendingAnchor.reached
    ? scrollDestination(pendingAnchor.reached)
    : pendingAnchor.arrival;
  const distance = Math.abs(window.scrollY - place);
  if (distance > pendingAnchor.nearest + READER_SCROLL_PX) return releasePendingAnchor();
  pendingAnchor.nearest = Math.min(pendingAnchor.nearest, distance);
}

/**
 * Va à la cible de l'ancre en attente quand elle vient d'apparaître ou qu'elle a bougé dans la page
 * depuis qu'on l'a atteinte ; rien sinon. Les blocs repliés qui la contiennent s'ouvrent. Dans une
 * étape masquée, la cible attend que l'étape soit affichée : l'appelant de `revealAnchor` l'affiche,
 * puis rappelle cette fonction une fois la fiche rendue.
 */
export function keepPendingAnchor() {
  if (!pendingAnchor) return;
  // L'adresse a changé sans passer par la fiche (autre page, autre ancre) : l'ancre n'est plus
  // celle du lecteur.
  if (
    window.location.pathname !== pendingAnchor.pathname ||
    window.location.hash !== `#${pendingAnchor.anchor}`
  ) {
    return releasePendingAnchor();
  }
  const target = anchorTarget(
    pendingAnchor.anchor,
    pendingAnchor.budgetTarget,
    pendingAnchor.allowStatistics,
  );
  if (!target) return;
  if (target === pendingAnchor.reached && Math.abs(pageTop(target) - pendingAnchor.top) < 1) return;
  const hiddenStep = hiddenStepOf(target);
  if (hiddenStep) return pendingAnchor.openStep(hiddenStep);
  let parent = target.closest("details");
  while (parent) {
    parent.open = true;
    parent = parent.parentElement?.closest("details") ?? null;
  }
  target.scrollIntoView?.({ block: "start" });
  if (pendingAnchor.focusTarget) focusReachedTarget(target);
  pendingAnchor.reached = target;
  pendingAnchor.top = pageTop(target);
  pendingAnchor.nearest = Math.abs(window.scrollY - scrollDestination(target));
}

/**
 * Fait défiler jusqu'à l'ancre (voir `anchorTarget`) et ouvre les blocs repliés qui la contiennent.
 * L'ancre reste en attente jusqu'au premier geste du lecteur, au plus `PENDING_ANCHOR_MS` : les
 * blocs chargés à la demande y ramènent (`keepAnchorAfterLateContent`), y compris quand la cible
 * n'existe pas encore. Elle est libérée plus tôt si la page est masquée, si le lecteur fait défiler
 * la page sans geste vu, ou si l'adresse change.
 */
export function revealAnchor(
  anchor: string,
  budgetTarget: string,
  allowStatistics = true,
  {
    openStep = () => {},
    focusTarget = false,
  }: {
    /**
     * Affiche l'étape masquée qui contient la cible (voir `keepPendingAnchor`) ; une page sans
     * étapes n'en a pas besoin.
     */
    openStep?: (step: SaleDetailStepId) => void;
    /** Le lien suivi est dans une étape que l'arrivée masque : la cible atteinte prend le focus. */
    focusTarget?: boolean;
  } = {},
) {
  releasePendingAnchor();
  pendingAnchor = {
    anchor,
    pathname: window.location.pathname,
    budgetTarget,
    allowStatistics,
    reached: null,
    top: 0,
    arrival: window.scrollY,
    openStep,
    focusTarget,
    nearest: 0,
    timeout: setTimeout(releasePendingAnchor, PENDING_ANCHOR_MS),
  };
  for (const gesture of READER_GESTURES) {
    window.addEventListener(gesture, releasePendingAnchor, { capture: true, passive: true });
  }
  window.addEventListener("scroll", releaseWhenReaderScrolls, { passive: true });
  document.addEventListener("visibilitychange", releaseWhenHidden);
  keepPendingAnchor();
}

/**
 * Ce dont dépend la cible a changé sans visite d'ancre (le plafond s'ouvre après coup, par
 * exemple) : l'ancre encore en attente suit sa nouvelle cible. Rien si le lecteur l'a quittée.
 */
export function retargetPendingAnchor(budgetTarget: string, allowStatistics = true) {
  if (!pendingAnchor) return;
  pendingAnchor.budgetTarget = budgetTarget;
  pendingAnchor.allowStatistics = allowStatistics;
  keepPendingAnchor();
}

/**
 * À poser en `ref` sur l'élément qui enveloppe un bloc chargé à la demande : à son arrivée, puis
 * chaque fois que sa taille change (une réponse reçue après lui), la fiche revient à l'ancre en
 * attente si ce bloc l'a déplacée ou en est la cible. Rien ne bouge si le lecteur a fait un geste
 * depuis, ni si rien n'a été inséré au-dessus de la cible.
 */
export function keepAnchorAfterLateContent(element: HTMLElement | null) {
  if (!element) return;
  keepPendingAnchor();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(keepPendingAnchor);
  observer.observe(element);
  return () => observer.disconnect();
}

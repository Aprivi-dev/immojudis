import { saleEventKind } from "@/lib/sale-procedure-labels";
import type { SaleVenueType } from "@/lib/types";

/**
 * Les six parties de la fiche, dans l'ordre de la page. L'id d'une partie est aussi son ancre : les
 * liens du sommaire et de tout le site y mènent.
 */
export type SaleDetailPart =
  | "points-a-verifier"
  | "parcelle"
  | "prix"
  | "bien"
  | "dossier"
  | "demarches";

export const SALE_DETAIL_PARTS: ReadonlyArray<{
  id: SaleDetailPart;
  /** Libellé du sommaire ; celui des démarches dépend du lieu de la vente (`partLabel`). */
  label: string;
}> = [
  { id: "points-a-verifier", label: "À vérifier" },
  { id: "parcelle", label: "La parcelle" },
  { id: "prix", label: "Le prix" },
  { id: "bien", label: "Le bien" },
  { id: "dossier", label: "Le dossier" },
  { id: "demarches", label: "Les démarches" },
];

/** Les blocs repliés de la partie « Le dossier ». */
type SaleDetailFold =
  | "pieces"
  | "marche"
  | "statistiques"
  | "urbanism"
  | "risques-commune"
  | "works"
  | "financing"
  | "historique";

/** Ce qu'une ancre fait charger : une partie, ou un seul bloc du dossier. */
export type SaleDetailSection = SaleDetailPart | SaleDetailFold;

const SALE_EVENT_PART_LABELS = {
  audience: "L’audience",
  seance: "La séance",
  echeance: "L’échéance",
} as const;

/** Une action de la fiche : un lien vers une de ses ancres, ou vers une page du site. */
export type SaleDetailAction = { href: string; label: string };

/** L'id du titre d'une partie (`DetailPart`), que le sommaire fait prendre au focus. */
export function partTitleId(part: SaleDetailPart): string {
  return `${part}-title`;
}

/**
 * Le libellé d'une partie dans le sommaire. Les démarches portent le nom du rendez-vous de la vente
 * (« L'audience », « La séance », « L'échéance ») ; sans rendez-vous connu, « Les démarches ».
 */
export function partLabel(part: SaleDetailPart, venueType: SaleVenueType): string {
  const eventKind = part === "demarches" ? saleEventKind(venueType) : null;
  return eventKind
    ? SALE_EVENT_PART_LABELS[eventKind]
    : SALE_DETAIL_PARTS.find((item) => item.id === part)!.label;
}

/** « Les pièces » du dossier : cible du lien « Où consulter le cahier » des mentions de l'avocat. */
export const SALE_DETAIL_PIECES_HREF = `#${"pieces" satisfies SaleDetailSection}`;

/** « Urbanisme et cadastre » du dossier, où mène le résumé « La parcelle ». */
export const SALE_DETAIL_LAND_HREF = `#${"urbanism" satisfies SaleDetailSection}`;
/** « Risques de la commune » du dossier. */
export const SALE_DETAIL_COMMUNE_RISKS_HREF = `#${"risques-commune" satisfies SaleDetailSection}`;

/** « Ma liste pour la visite » (`VisitChecklist`), dans les démarches. */
export const VISIT_CHECKLIST_ID = "liste-visite";
/** Cible du lien « Ma liste pour la visite » de la ligne visite de la liste des étapes. */
export const VISIT_CHECKLIST_HREF = `#${VISIT_CHECKLIST_ID}`;

/** Les blocs statistiques du tribunal, fermés tant que leur drapeau l'est. */
const STATISTICS_ANCHORS = [
  "statistiques",
  "scenarios",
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
 * Les ancres de chaque bloc. Celles des anciens onglets (`#estimation`, `#travaux`…) et des sections de
 * la fiche publique (`#le-bien`, `#analyse`, `#marche-local`…) mènent à leur pendant.
 */
const SECTION_ANCHORS: ReadonlyArray<readonly [SaleDetailSection, readonly string[]]> = [
  ["points-a-verifier", ["points-a-verifier", "risks"]],
  ["parcelle", ["parcelle", "la-parcelle"]],
  [
    "prix",
    [
      "prix",
      "estimation",
      "budget",
      "budget-analysis",
      "summary",
      "calculation",
      "why-this-ceiling",
      "analyse",
    ],
  ],
  // `pepite` : bloc « Pourquoi cette pépite ».
  ["bien", ["bien", "apercu", "localisation", "caracteristiques", "pepite", "le-bien"]],
  ["dossier", ["dossier"]],
  [
    "pieces",
    [
      "pieces",
      "documents",
      "lecture-pieces",
      "ecarts-annonce",
      "questions-dossier",
      "pieces-et-verifications",
    ],
  ],
  ["marche", ["marche", "market", "quartier", "marche-local"]],
  ["statistiques", [...STATISTICS_ANCHORS, "tribunal-perspective"]],
  ["urbanism", ["urbanism", "urbanisme-risques"]],
  ["risques-commune", ["risques-commune"]],
  ["works", ["works", "travaux", "travaux-financement"]],
  ["financing", ["financing", "financement"]],
  ["historique", ["historique"]],
  [
    "demarches",
    [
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
  ],
];

/**
 * Le bloc d'une ancre connue, `null` pour une ancre hors du dossier (la carte de déblocage…). Les
 * statistiques du tribunal restent fermées tant que leur drapeau l'est : leurs ancres ramènent alors
 * au début du dossier.
 */
export function sectionForAnchor(anchor: string, allowStatistics = true): SaleDetailSection | null {
  if (!allowStatistics && STATISTICS_ANCHORS.includes(anchor)) return "dossier";
  return SECTION_ANCHORS.find(([, anchors]) => anchors.includes(anchor))?.[0] ?? null;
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
      : anchor === "why-this-ceiling"
        ? "summary"
        : null;
  const section = sectionForAnchor(anchor, allowStatistics);
  return (
    document.getElementById(anchor) ??
    (fallback ? document.getElementById(fallback) : null) ??
    (section ? document.getElementById(section) : null) ??
    // Un bloc du dossier absent pour ce compte : le début du dossier.
    (section ? document.getElementById("dossier" satisfies SaleDetailPart) : null)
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
 * depuis qu'on l'a atteinte ; rien sinon. Les blocs repliés qui la contiennent s'ouvrent.
 */
function keepPendingAnchor() {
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
  let parent = target.closest("details");
  while (parent) {
    parent.open = true;
    parent = parent.parentElement?.closest("details") ?? null;
  }
  target.scrollIntoView?.({ block: "start" });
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
export function revealAnchor(anchor: string, budgetTarget: string, allowStatistics = true) {
  releasePendingAnchor();
  pendingAnchor = {
    anchor,
    pathname: window.location.pathname,
    budgetTarget,
    allowStatistics,
    reached: null,
    top: 0,
    arrival: window.scrollY,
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
 * Vrai quand la page servie a été lue avant que la fiche ne réponde et que le lecteur n'est plus là où
 * le navigateur l'a mené : il a fait défiler la page, ou l'a rechargée plus loin. Encore en haut de la
 * page, rien ne dit qu'il est parti.
 */
export function readerLeftServedAnchor(
  anchor: string,
  budgetTarget: string,
  allowStatistics = true,
): boolean {
  if (window.scrollY <= 0) return false;
  const target = anchorTarget(anchor, budgetTarget, allowStatistics);
  return !target || Math.abs(window.scrollY - scrollDestination(target)) > READER_SCROLL_PX;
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

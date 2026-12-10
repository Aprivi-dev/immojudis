/**
 * Les sept sections de la fiche, sur une seule page (sommaire numéroté collant), et le chemin des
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
  number: string;
  label: string;
  /** Libellé affiché dans le sommaire, qui n'a pas la place des libellés complets. */
  shortLabel: string;
  /** La question à laquelle la section répond, dite sous son titre. */
  question: string;
}> = [
  {
    id: "bien",
    number: "01",
    label: "Le bien",
    shortLabel: "Le bien",
    question: "Qu’est-ce qui est vendu, et qu’en sait-on ?",
  },
  {
    id: "prix",
    number: "02",
    label: "Prix et plafond",
    shortLabel: "Plafond",
    question: "Quel prix ne pas dépasser ?",
  },
  {
    id: "pieces",
    number: "03",
    label: "Pièces du dossier",
    shortLabel: "Pièces",
    question: "Que disent les pièces, et lesquelles manquent ?",
  },
  {
    id: "marche",
    number: "04",
    label: "Marché et comparables",
    shortLabel: "Comparables",
    question: "Que vaut ce bien sur son marché ?",
  },
  {
    id: "urbanisme-risques",
    number: "05",
    label: "Urbanisme et risques",
    shortLabel: "Urbanisme",
    question: "Quelles contraintes pèsent sur le terrain ?",
  },
  {
    id: "travaux-financement",
    number: "06",
    label: "Travaux et financement",
    shortLabel: "Financement",
    question: "Combien prévoir en plus du prix ?",
  },
  {
    id: "demarches",
    number: "07",
    label: "Démarches",
    shortLabel: "Démarches",
    question: "Que faire, et avant quelle date ?",
  },
];

/** Section 05 « Pièces du dossier » : cible du lien « Où consulter le cahier » des mentions de l'avocat. */
export const SALE_DETAIL_PIECES_HREF = `#${"pieces" satisfies SaleDetailSection}`;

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
    // Bloc « Pourquoi cette pépite » : en tête de la section.
    "pepite",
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
  ],
  marche: ["marche", "market", "quartier"],
  "urbanisme-risques": ["urbanisme-risques", "urbanism"],
  "travaux-financement": ["travaux-financement", "travaux", "works", "financement", "financing"],
  pieces: ["pieces", "documents", "lecture-pieces"],
  demarches: ["demarches", "rendez-vous", "participation", "lawyer", "sale-timeline"],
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
 * La section d'une ancre connue, `null` pour une ancre hors des sections (`#mon-dossier`, la carte
 * de déblocage…). Les statistiques du tribunal restent fermées tant que leur drapeau l'est : leurs
 * ancres ramènent alors en haut de la fiche.
 */
export function sectionForAnchor(anchor: string, allowStatistics = true): SaleDetailSection | null {
  if (STATISTICS_ANCHORS.includes(anchor)) return allowStatistics ? "marche" : "bien";
  for (const section of SALE_DETAIL_SECTIONS) {
    if (SECTION_ANCHORS[section.id].includes(anchor)) return section.id;
  }
  return null;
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
 * L'ancre en attente : celle où la fiche vient de mener, tenue jusqu'au premier geste du lecteur.
 * Les blocs chargés à la demande (« Mon dossier », ceux des démarches, les questions pour l'avocat)
 * arrivent après la navigation : au-dessus de la cible, ils la repoussent hors de l'écran, et le
 * navigateur ne compense pas (ce qu'il garde en haut de l'écran est au-dessus d'eux) ; cible
 * eux-mêmes, ils n'existaient pas quand il a cherché l'ancre.
 * Une seule à la fois, comme l'adresse dont elle vient.
 */
let pendingAnchor: {
  anchor: string;
  target: () => HTMLElement | null;
  /** La cible atteinte en dernier et sa place dans la page : ce qui dit qu'elle a bougé depuis. */
  reached: HTMLElement | null;
  top: number;
} | null = null;

function pageTop(element: HTMLElement) {
  return element.getBoundingClientRect().top + window.scrollY;
}

function releasePendingAnchor() {
  pendingAnchor = null;
  for (const gesture of READER_GESTURES) {
    window.removeEventListener(gesture, releasePendingAnchor, true);
  }
}

/**
 * Va à la cible de l'ancre en attente quand elle vient d'apparaître ou qu'elle a bougé dans la page
 * depuis qu'on l'a atteinte ; rien sinon. Les blocs repliés qui la contiennent s'ouvrent.
 */
function keepPendingAnchor() {
  if (!pendingAnchor) return;
  // L'adresse a changé sans passer par la fiche (autre page) : l'ancre n'est plus celle du lecteur.
  if (window.location.hash !== `#${pendingAnchor.anchor}`) return releasePendingAnchor();
  const target = pendingAnchor.target();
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
}

/**
 * Fait défiler jusqu'à l'ancre (voir `anchorTarget`) et ouvre les blocs repliés qui la contiennent.
 * L'ancre reste en attente jusqu'au premier geste du lecteur : les blocs chargés à la demande y
 * ramènent (`keepAnchorAfterLateContent`), y compris quand la cible n'existe pas encore.
 */
export function revealAnchor(anchor: string, budgetTarget: string, allowStatistics = true) {
  releasePendingAnchor();
  pendingAnchor = {
    anchor,
    target: () => anchorTarget(anchor, budgetTarget, allowStatistics),
    reached: null,
    top: 0,
  };
  for (const gesture of READER_GESTURES) {
    window.addEventListener(gesture, releasePendingAnchor, { capture: true, passive: true });
  }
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

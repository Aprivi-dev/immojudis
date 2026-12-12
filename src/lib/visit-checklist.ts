import { propertyFamily } from "@/lib/property-type-family";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { visitToPrepare } from "@/lib/sale-key-facts";
import type { AuctionSale } from "@/lib/types";
import type { VisitCheckKey, VisitCheckValue } from "@/lib/visit-checks";
import {
  MAX_WORKS_BREAKDOWN_ITEMS,
  worksBreakdownKindLabel,
  type WorksBreakdownAddition,
  type WorksBreakdownPost,
} from "@/lib/works-breakdown";

/**
 * « Ma liste pour la visite » (N20, palier 0) : ce qu'il est utile de regarder ou de demander avant,
 * pendant et après la visite. Seule source des textes de la liste et de leurs règles ; le composant
 * (`VisitChecklist`) ne fait que les afficher. Le titre est dans `visit-checks.ts`. Deux choses
 * s'enregistrent : le poste vide qu'une ligne du bien ajoute au détail des travaux (palier 3), dans le
 * navigateur ; et, sur le compte, la réponse « Vu » ou « Pas pu voir » aux lignes qui portent une clé
 * `check` (palier 1, `visit-checks.ts`) : celles du bien et les deux premières des abords, jamais
 * l'occupation, les démarches d'avant et d'après la visite ni la date.
 */

export const VISIT_CHECKLIST_INTRO =
  "Ce qu’il est utile de regarder ou de demander, avant, pendant et après la visite. Cette liste n’est pas complète et ne dit rien de l’état du bien : vos constats, les pièces du dossier et les professionnels que vous consultez le disent.";

/** Les deux réponses à une ligne, sur ses boutons et dans la liste en lecture seule. */
export const VISIT_CHECK_LABELS: Record<VisitCheckValue, string> = {
  vu: "Vu",
  pas_pu_voir: "Pas pu voir",
};

/**
 * Pour les lecteurs d'écran seulement : la question de chaque ligne (elle suit le texte de la ligne
 * dans le nom de ses deux puces), et ce que dit la réponse affichée en lecture seule.
 */
export const VISIT_CHECK_QUESTION = "Avez-vous pu regarder ce point ?";
export const VISIT_CHECK_MEANINGS: Record<VisitCheckValue, string> = {
  vu: "vous avez pu regarder ce point",
  pas_pu_voir: "vous n’avez pas pu regarder ce point",
};

/**
 * Au-dessus des rubriques, pour un compte qui peut répondre : la consigne, puis la mention de la
 * relecture juridique du 12/12 (mot pour mot), suivie d'un lien vers la page Confidentialité. Dans ces
 * deux textes comme dans les deux suivants, les espaces des guillemets sont insécables : un guillemet
 * ne reste pas seul en bout de ligne.
 */
export const VISIT_CHECKS_INTRO =
  "Marquez chaque point «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0».";
export const VISIT_CHECKS_NOTICE =
  "«\u00a0Vu\u00a0» veut dire que vous avez pu regarder ce point ; vos réponses sont enregistrées sur votre compte, visibles de vous seul, et effacées au plus tard 6 mois après l’audience.";

/** Un compte qui pourrait répondre, sur une vente qu'il ne suit pas : les réponses vont sur le favori. */
export const VISIT_CHECKS_FOLLOW =
  "Suivez cette vente (le cœur) pour enregistrer vos réponses «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0» sur votre compte.";

/** Un compte sans le droit et sans réponse, quand l'offre Analyse peut vraiment s'acheter. */
export const VISIT_CHECKS_INVITE =
  "L’offre Analyse permet de marquer chaque point «\u00a0Vu\u00a0» ou «\u00a0Pas pu voir\u00a0» et de retrouver vos réponses sur votre compte.";

/** Un compte qui a perdu le droit (fin d'abonnement, vente non débloquée) et garde des réponses. */
export const VISIT_CHECKS_READ_ONLY =
  "Vos réponses enregistrées restent affichées. Pour les modifier, il faut l’offre Analyse ou cette vente débloquée ; vous pouvez les effacer.";
export const VISIT_CHECKS_ERASE_LABEL = "Effacer mes réponses";
/** « Effacer mes réponses » se confirme sur place : l'avertissement, puis le bouton qui efface. */
export const VISIT_CHECKS_ERASE_WARNING = "Vos réponses seront effacées définitivement.";
export const VISIT_CHECKS_ERASE_CONFIRM_LABEL = "Confirmer l’effacement";

/** Ce qu'un enregistrement réussi a fait : une réponse posée, une réponse retirée, toutes effacées. */
export type VisitChecksSaved = VisitCheckValue | "removed" | "erased";

/** Ce que la région vivante de la liste dit d'un enregistrement réussi. */
export function visitChecksSavedMessage(saved: VisitChecksSaved): string {
  if (saved === "removed") return "Réponse retirée.";
  if (saved === "erased") return "Vos réponses sont effacées.";
  return `Réponse « ${VISIT_CHECK_LABELS[saved]} » enregistrée.`;
}

/** Le guide de la ressource « Lire le cahier des conditions de vente et préparer la visite ». */
export const VISIT_GUIDE = {
  href: "/ressources/lire-cahier-conditions-vente-preparer-visite",
  label: "Lire le guide : préparer la visite",
} as const;

/**
 * Le bloc de la fiche où mène une ligne : `visit` les rendez-vous de la vente, `pieces` les pièces du
 * dossier, `works` le détail des travaux, `ceiling` le plafond. Le composant en tire l'ancre.
 */
export type VisitChecklistTarget = "visit" | "pieces" | "works" | "ceiling";

/**
 * `works` : le poste du détail des travaux que la ligne permet d'ajouter, vide. `check` : la clé sous
 * laquelle le compte enregistre sa réponse « Vu » ou « Pas pu voir » à la ligne (`visit-checks.ts`).
 */
export type VisitChecklistLine = {
  text: string;
  target?: VisitChecklistTarget;
  works?: WorksBreakdownPost;
  check?: VisitCheckKey;
};

export type VisitChecklistRubric = {
  id: "avant" | "bien" | "abords" | "occupation" | "apres";
  title: string;
  lines: VisitChecklistLine[];
};

export type VisitChecklist = {
  /** La prochaine visite publiée, le créneau à confirmer, ou la demande de date à l'organisateur. */
  date: VisitChecklistLine;
  rubrics: VisitChecklistRubric[];
  /** Qui interroger sur l'occupation, selon le lieu de la vente. */
  footer: string;
};

/** Selon le lieu de la vente : `unknown` pour une vente en ligne ou d'un lieu à confirmer. */
type Venue = "tribunal" | "outside" | "unknown";

const DOCUMENTS_LINE: Record<Venue, string> = {
  tribunal:
    "Relire le cahier des conditions de vente, en particulier le procès-verbal de description, et les diagnostics.",
  outside: "Relire le cahier des charges et les diagnostics.",
  unknown: "Relire les documents de la vente et les diagnostics.",
};

const OCCUPATION_OUTSIDE_TRIBUNAL =
  "Pour savoir ce que l’occupation du bien change pour vous, interrogez un avocat ou un notaire.";

const FOOTER: Record<Venue, string> = {
  tribunal:
    "Seul un avocat peut vous conseiller sur l’occupation du bien et les droits qui s’y attachent.",
  outside: OCCUPATION_OUTSIDE_TRIBUNAL,
  unknown: OCCUPATION_OUTSIDE_TRIBUNAL,
};

const NO_VISIT_LINE = "Aucune date de visite publiée : demandez-la à l’organisateur de la vente.";

/** Des visites sont publiées (bloc `#rendez-vous`), mais aucune n'est affichable comme prochaine. */
const VISIT_TO_CONFIRM_LINE = "Créneau de visite à confirmer auprès de l’organisateur de la vente.";

const SURFACES_LINE: VisitChecklistLine = {
  text: "Nombre de pièces et surfaces, à comparer aux documents de la vente (procès-verbal de description s’il y en a un, diagnostics), et pas seulement à l’annonce.",
  check: "surfaces",
};

/**
 * Les constats d'un bien bâti, après la ligne des surfaces : sans objet pour un terrain. Chacun porte
 * le poste du détail des travaux qui lui correspond ; « Cuisine et salle de bains » porte la cuisine.
 */
const BUILDING_LINES: VisitChecklistLine[] = [
  {
    text: "Humidité et infiltrations : murs, plafonds, bas des fenêtres.",
    works: { kind: "autre", label: "Humidité" },
    check: "humidite",
  },
  {
    text: "Fissures : murs, plafonds, façade.",
    works: { kind: "autre", label: "Fissures" },
    check: "fissures",
  },
  {
    text: "Électricité : tableau, prises, compteur.",
    works: { kind: "electricite", label: "" },
    check: "electricite",
  },
  {
    text: "Plomberie et eau chaude.",
    works: { kind: "plomberie", label: "" },
    check: "plomberie",
  },
  {
    text: "Chauffage et ventilation.",
    works: { kind: "chauffage", label: "" },
    check: "chauffage",
  },
  {
    text: "Fenêtres et portes.",
    works: { kind: "menuiseries", label: "" },
    check: "fenetres_portes",
  },
  {
    text: "Toiture et façade, quand elles sont visibles.",
    works: { kind: "toiture", label: "" },
    check: "toiture_facade",
  },
  {
    text: "Cuisine et salle de bains.",
    works: { kind: "cuisine", label: "" },
    check: "cuisine_sdb",
  },
  { text: "Sols et murs.", works: { kind: "sols", label: "" }, check: "sols_murs" },
];

/** Le bouton d'une ligne qui porte un poste, et le lien du message qui suit un ajout. */
export const VISIT_WORKS_ADD_LABEL = "Ajouter au détail des travaux";
export const VISIT_WORKS_OPEN_LABEL = "Ouvrir le détail des travaux";

/** Le poste comme le détail des travaux le montre : son type, puis sa précision s'il en a une. */
export function visitWorksPostName(post: WorksBreakdownPost): string {
  const kind = worksBreakdownKindLabel(post.kind);
  return post.label ? `${kind} (${post.label})` : kind;
}

/** Le retour d'un clic sur « Ajouter au détail des travaux ». */
export function visitWorksMessage(
  outcome: WorksBreakdownAddition["outcome"],
  post: WorksBreakdownPost,
): string {
  const name = visitWorksPostName(post);
  if (outcome === "present") return `Le poste « ${name} » est déjà dans le détail des travaux.`;
  if (outcome === "full") {
    return `Le détail des travaux est complet (${MAX_WORKS_BREAKDOWN_ITEMS} postes).`;
  }
  return `Poste « ${name} » ajouté au détail des travaux, sur cet appareil. Saisissez quantité et coût : Immojudis ne propose aucun prix.`;
}

function venueOf(sale: AuctionSale): Venue {
  const { venueType } = getSaleProcedure(sale);
  if (venueType === "tribunal") return "tribunal";
  return venueType === "notary" || venueType === "state" ? "outside" : "unknown";
}

/**
 * Un terrain, d'après la famille de son type (`propertyFamily`, seule règle de classement). Un type
 * à confirmer (`propertyTypeToConfirm`) ne suffit pas : la liste garde alors les constats d'un bien
 * bâti.
 */
function isLand(sale: AuctionSale, typeToConfirm: boolean): boolean {
  return !typeToConfirm && propertyFamily(sale.property_type) === "land";
}

/**
 * Les rubriques de la liste pour cette vente ; `null` pour une vente passée, reportée ou annulée
 * (comme la liste « Préparer mon audience »).
 */
export function visitChecklist({
  sale,
  ceilingTerm,
  dateBlocked = false,
  typeToConfirm,
  now = new Date(),
}: {
  sale: AuctionSale;
  /** « enchère plafond » ou « offre plafond » : le nom du plafond de la fiche ; `null` sans plafond. */
  ceilingTerm: string | null;
  /** La date est en cours de vérification (relecture IA) : aucun créneau de visite n'est donné. */
  dateBlocked?: boolean;
  /** Le type de bien est à confirmer (`propertyTypeToConfirm` de `listing-evidence.ts`). */
  typeToConfirm: boolean;
  now?: Date;
}): VisitChecklist | null {
  const visit = visitToPrepare(sale, { dateBlocked, now });
  if (!visit) return null;
  const venue = venueOf(sale);

  return {
    date:
      visit.kind === "next"
        ? { text: `Prochaine visite publiée : ${visit.slot}`, target: "visit" }
        : visit.kind === "toConfirm"
          ? { text: VISIT_TO_CONFIRM_LINE, target: "visit" }
          : { text: NO_VISIT_LINE },
    rubrics: [
      {
        id: "avant",
        title: "Avant d’y aller",
        lines: [
          {
            text: "Confirmer le créneau et le lieu du rendez-vous auprès de l’organisateur de la vente.",
          },
          { text: DOCUMENTS_LINE[venue], target: "pieces" },
          {
            text: "Demander si les photos sont autorisées. Ne photographiez ni les personnes, ni leurs papiers, ni leurs effets personnels.",
          },
          { text: "Demander si la visite comprend les parties communes, la cave, le parking." },
          { text: "Prévoir une lampe, un mètre, de quoi noter." },
        ],
      },
      {
        id: "bien",
        title: "Sur place : le bien",
        lines: [SURFACES_LINE, ...(isLand(sale, typeToConfirm) ? [] : BUILDING_LINES)],
      },
      {
        id: "abords",
        title: "Sur place : l’immeuble et les abords",
        lines: [
          {
            text: "Parties communes, s’il y en a : entrée, escaliers, caves, compteurs.",
            check: "parties_communes",
          },
          { text: "Bruit, lumière, accès, stationnement.", check: "bruit_acces" },
          { text: "Noter ce que vous n’avez pas pu voir." },
        ],
      },
      {
        id: "occupation",
        title: "Occupation",
        lines: [
          {
            text: "Le bien paraît-il habité ? Notez ce que vous voyez du bien (meubles, effets), sans nom ni photo des personnes.",
          },
          {
            text: "Posez vos questions sur l’occupation à l’organisateur de la vente, pas aux occupants. La situation d’occupation se lit dans les documents de la vente.",
          },
        ],
      },
      {
        id: "apres",
        title: "Après la visite",
        lines: [
          { text: "Faire chiffrer les travaux par un professionnel si le bien est à rénover." },
          // Le titre du panneau ouvert par « Détailler les travaux » (`WorksBreakdownPanel`).
          {
            text: "Reporter vos montants dans « Détail de vos travaux ».",
            target: "works",
          },
          ...(ceilingTerm
            ? [{ text: `Mettre à jour votre ${ceilingTerm}.`, target: "ceiling" as const }]
            : []),
        ],
      },
    ],
    footer: FOOTER[venue],
  };
}

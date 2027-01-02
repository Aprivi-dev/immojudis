/**
 * Résumé « La parcelle » d'une vente : niveau de certitude, urbanisme, trois points au plus, et ce qui n'a pas pu être
 * vérifié. MODULE PUR, appelé par le serveur seulement : les textes sont rédigés ici, le navigateur les affiche tels quels
 * (`import type` côté écran).
 */
import { formatSurface } from "@/lib/format/numbers";
import {
  compareListingZone,
  documentDoubt,
  LAND_ZONE_FAMILY_TEXT,
  landZoneFamily,
  totalSurface,
  type LandParcelCertainty,
} from "@/lib/land-report-coherence";
import {
  ambiguousSentences,
  missingReferences,
  missingSentences,
  shortList,
  unreadReferences,
} from "@/lib/land-report-missing-references";
import {
  landGround,
  landSourceGaps,
  landZoning,
  listed,
  parcelName,
  parcelsRead,
  parcelsUnder,
  withoutPadding,
  type LandGround,
} from "@/lib/land-report-summary-ground";
import { buildingLine } from "@/lib/land-report-summary-building";
import { isFloodAlreadyRaised, landSummaryPoints } from "@/lib/land-report-summary-points";
import type {
  LandParcel,
  LandParcelReference,
  LandReport,
  LandSourceCheck,
  LandZone,
} from "@/lib/land-report-types";
import type { PropertyFamily } from "@/lib/property-type-family";

/** À augmenter quand une règle ou une phrase change : les résumés gardés sont alors refaits, sans appel extérieur. */
export const LAND_SUMMARY_VERSION = "land-summary-5";

/** Ce que l'annonce apporte au résumé, en plus du dossier du terrain. */
export type LandSummaryContext = {
  propertyFamily: PropertyFamily;
  /** Surface de terrain annoncée, en m². */
  landSurfaceM2: number | null;
  /** Année de construction écrite par l'annonce. */
  yearBuilt: number | null;
  /** Zone du PLU citée par l'annonce (`listingPluZone`). */
  listingZone: string | null;
  /** Qui organise la vente : choisit « l'avocat poursuivant », « le notaire »… */
  venue: "court" | "notary" | "state" | "other";
  /** Types des risques déjà relevés dans les pièces (`sale.risks`), pour ne pas répéter un sujet. */
  knownRiskTypes: string[];
  /** Vente passée ou annulée : identité et preuve seulement. */
  closed: boolean;
  /** La pièce qui cite la parcelle, avec son article : « le cahier des conditions de vente ». */
  citingDocument?: { label: string; page: number | null; url: string | null };
};

export type LandSummaryPoint = { key: string; title: string; check: string };

export type LandSummary = {
  version: string;
  level: LandParcelCertainty;
  /** « Parcelle AB 12 · 640 m² au cadastre ». */
  identity: string;
  /** D'où vient la parcelle ; l'adresse de la pièce quand une pièce la cite. */
  proof: { text: string; documentUrl: string | null };
  /** Phrases propres au type de bien ou au nombre de parcelles. */
  notes: string[];
  /** Ligne « Urbanisme », ou `null` si elle n'a pas de sens pour ce bien. */
  planning: string | null;
  /** Ligne « Bâtiment » et ses précisions ; absent ou `null` : rien de sûr à dire. */
  building?: { text: string; notes: string[] } | null;
  /** Titre de la liste des points, ou `null` s'il n'y en a pas. */
  pointsHeading: string | null;
  /** Trois au plus. */
  points: LandSummaryPoint[];
  /** Constats en plus, à lire dans le dossier complet. */
  morePoints: number;
  /** « Déjà relevé dans les pièces, plus haut : inondation. » ; absent ou `null` : rien à rappeler. */
  alreadyRaised?: string | null;
  /** Ce qui remplace la liste quand elle est vide : « Rien de particulier… » ou « Vérification incomplète ». */
  nothingFound: { title: string; text: string } | null;
  /** « Non vérifié : inondation, argiles (source indisponible)… » */
  unverified: string | null;
  /** Contours à dessiner, section et numéro tels qu'on les écrit (« AB », « 12 ») ; vide si aucune parcelle n'est retenue. */
  parcels: Pick<LandParcel, "id" | "section" | "number" | "geometry">[];
  /** Date de lecture des sources officielles (ISO). */
  readAt: string;
  /** Les sources qui ont servi à ce résumé. */
  sources: { label: string; url: string }[];
};

/** Réponse de `GET /api/v1/sales/[id]/land-summary`. */
export type LandSummaryResponse =
  | { status: "ready"; summary: LandSummary }
  /** Rien de prêt : `GET …/land-report` calcule le dossier et rend `{ report, summary }`. */
  | { status: "pending" }
  /**
   * Aucune recherche n'est lancée. `closed` : vente passée ou annulée, sans dossier gardé. `withheld` :
   * vente exclue à la demande d'une personne.
   */
  | { status: "absent"; reason: "closed" | "withheld" };

/** À qui demander, après « demandez » et après « auprès ». */
const SELLERS: Record<LandSummaryContext["venue"], { to: string; from: string }> = {
  court: { to: "à l’avocat poursuivant", from: "de l’avocat poursuivant" },
  notary: { to: "au notaire", from: "du notaire" },
  state: { to: "au service qui vend", from: "du service qui vend" },
  other: { to: "à l’organisateur de la vente", from: "de l’organisateur de la vente" },
};

/** Trois points au plus, le reste se lit dans le dossier. */
const MAX_POINTS = 3;

export function buildLandSummary(report: LandReport, context: LandSummaryContext): LandSummary {
  const seller = SELLERS[context.venue];
  const conditions =
    context.venue === "court" ? "cahier des conditions de vente" : "cahier des charges";
  const ground = landGround(report, context);
  const { level, identified } = ground;
  const identity = describeParcel(report, context, level, { seller, conditions });
  const summary: LandSummary = {
    version: LAND_SUMMARY_VERSION,
    level,
    identity: identity.title,
    proof: {
      // Vente passée ou annulée : ce que l'on sait, sans démarche à faire.
      text: [identity.fact, context.closed ? null : identity.ask].filter(Boolean).join(" "),
      documentUrl: identity.documentUrl ?? null,
    },
    notes: [],
    planning: null,
    building: null,
    pointsHeading: null,
    points: [],
    morePoints: 0,
    alreadyRaised: null,
    nothingFound: null,
    unverified: null,
    parcels: [],
    readAt: report.generatedAt,
    sources: usedSources(report, ["cadastre"]),
  };
  if (context.closed) return summary;
  const unread = unreadReferences(missingReferences(report.planning));
  // Des références qui se contredisent : rien de ce qui a été lu sur ces parcelles ne vaut pour le bien.
  if (level === "unknown" || (level === "doubtful" && documentDoubt(report.planning))) {
    return { ...summary, unverified: unverifiedLine([], unread) };
  }

  const zoning = landZoning(ground);
  const input = { ground, zoning, context, toSeller: seller.to };
  const points = landSummaryPoints(input);
  const raised = isFloodAlreadyRaised(input);
  const gaps = landSourceGaps(ground, context.propertyFamily, zoning);
  // Une carte des zones inondables muette ne dit pas si la commune est cartographiée.
  const floodIsOpen =
    !raised &&
    gaps.some(({ subject, gap }) => subject === "inondation" && !gap) &&
    !points.some(({ key }) => key === "flood" || key === "prevention-plan");
  const building = identified ? buildingLine(report, context, level) : null;
  return {
    ...summary,
    building,
    notes: identified ? parcelNotes(report, context, { seller, conditions }) : [],
    planning:
      context.propertyFamily === "apartment" || (!identified && !zoning.zones.length)
        ? null
        : planningLine(ground, zoning.zones, context),
    pointsHeading: !points.length
      ? null
      : level === "probable"
        ? "À regarder de près, si c’est bien cette parcelle"
        : "À regarder de près",
    points: points.slice(0, MAX_POINTS),
    morePoints: Math.max(0, points.length - MAX_POINTS),
    alreadyRaised: raised ? "Déjà relevé dans les pièces, plus haut : inondation." : null,
    nothingFound: points.length || raised ? null : nothingFound(ground, gaps, unread.length > 0),
    unverified:
      [
        unverifiedLine(gaps, unread),
        floodIsOpen ? "La carte des zones inondables ne couvre pas toutes les communes." : null,
      ]
        .filter(Boolean)
        .join(" ") || null,
    parcels: identified
      ? ground.parcels.map(({ id, section, number, geometry }) => ({
          id,
          section: withoutPadding(section),
          number: withoutPadding(number),
          geometry,
        }))
      : [],
    sources: usedSources(report, [
      "cadastre",
      ...(identified || zoning.zones.length ? (["planning"] as const) : []),
      ...(report.risks.checks.some((check) => wasRead(check) && parcelsRead(ground, check).length)
        ? (["risks"] as const)
        : []),
      ...(building ? (["buildings"] as const) : []),
    ]),
  };
}

const SOURCES = {
  cadastre: {
    label: "cadastre (DGFiP, IGN)",
    url: "https://www.cadastre.gouv.fr/",
    checks: /^cadastre\./,
  },
  planning: {
    label: "Géoportail de l’urbanisme",
    url: "https://www.geoportail-urbanisme.gouv.fr/",
    checks: /^gpu\./,
  },
  risks: { label: "Géorisques", url: "https://www.georisques.gouv.fr/", checks: /./ },
  buildings: {
    label: "BD TOPO (IGN), d’après les fichiers fonciers de la DGFiP",
    url: "https://www.data.gouv.fr/datasets/bd-topo-r",
  },
} as const;

const wasRead = ({ status }: LandSourceCheck) =>
  status === "available" || status === "empty" || status === "partial";

/** Parmi les sources utiles à ce résumé, celles qui ont répondu. */
function usedSources(
  { planning, risks }: LandReport,
  useful: (keyof typeof SOURCES)[],
): LandSummary["sources"] {
  return useful.flatMap((source) => {
    const { label, url } = SOURCES[source];
    // Citée seulement quand sa ligne existe : elle a donc répondu.
    if (source === "buildings") return [{ label, url }];
    const { checks } = SOURCES[source];
    const answered = (source === "risks" ? risks : planning).checks.some(
      (check) => checks.test(check.key) && wasRead(check),
    );
    return answered ? [{ label, url }] : [];
  });
}

/** À qui demander, et dans quelle pièce vérifier. */
type Words = { seller: { to: string; from: string }; conditions: string };

/** La parcelle en titre, ce qui la prouve, et ce qu'il reste à demander. */
type ParcelDescription = {
  title: string;
  fact: string;
  ask?: string;
  documentUrl?: string | null;
};

function describeParcel(
  { planning }: LandReport,
  context: LandSummaryContext,
  level: LandParcelCertainty,
  words: Words,
): ParcelDescription {
  const { parcels } = planning;
  const askReference = `Demandez la référence cadastrale ${words.seller.to}.`;
  switch (level) {
    case "confirmed": {
      const citation = citationOf(
        parcels.map(({ match }) => MATCH_SOURCES[match]),
        parcels.length,
        context.citingDocument,
      );
      return {
        title: identityOf(parcels, context.propertyFamily),
        fact: `${citation.text}${citation.link}retrouvée${parcels.length > 1 ? "s" : ""} au cadastre.`,
        documentUrl: citation.url,
      };
    }
    case "probable":
      return {
        title: identityOf(parcels, context.propertyFamily, "probable"),
        fact: "Trouvée à partir de l’adresse.",
        ask: `À confirmer dans le ${words.conditions} avant d’enchérir.`,
      };
    case "doubtful": {
      const doubt = documentDoubt(planning);
      if (doubt)
        return describeDocumentDoubt(planning, context.citingDocument, doubt, askReference);
      return {
        title: "Parcelle à confirmer",
        fact: `L’adresse mène à la parcelle ${parcelName(parcels[0]!)} (${formatSurface(parcels[0]!.surfaceM2)}), mais l’annonce indique ${formatSurface(context.landSurfaceM2)} de terrain.`,
        ask: askReference,
      };
    }
    case "several":
      return {
        title: "Plusieurs parcelles possibles",
        fact: `L’adresse touche ${parcels.length} parcelles : nous n’en choisissons aucune.`,
        ask: askReference,
      };
    case "unknown":
      return planning.references.cited > 0
        ? describeMissingReference(planning, context.citingDocument, words.seller.from)
        : {
            title: "Parcelle non identifiée",
            fact: wasSearched(planning)
              ? "Aucune référence cadastrale trouvée dans l’annonce, et l’adresse n’est pas assez précise."
              : "Aucune référence cadastrale trouvée dans l’annonce, et la recherche par l’adresse n’a pas abouti : une source n’a pas répondu.",
            ask: `À demander ${words.seller.to} : la section et le numéro de la parcelle.`,
          };
  }
}

function describeDocumentDoubt(
  { parcels, references }: LandReport["planning"],
  document: LandSummaryContext["citingDocument"],
  doubt: NonNullable<ReturnType<typeof documentDoubt>>,
  ask: string,
): ParcelDescription {
  const cited = [
    ...parcels.map((parcel) => ({ ...parcel, source: MATCH_SOURCES[parcel.match] })),
    ...(references.notFound ?? []),
  ];
  const fromDocument = cited.filter(({ source }) => source === "document");
  const others = cited.filter(({ source }) => source !== "document");
  const citation = citationOf(["document"], fromDocument.length, document);
  const name = (found: typeof cited) =>
    `${found.length > 1 ? "les parcelles" : "la parcelle"} ${shortList(found.map(parcelName))}`;
  const origin = others.some(({ source }) => source === "listing")
    ? "l’annonce"
    : "la référence enregistrée avec la vente";
  return {
    title: fromDocument.length > 1 ? "Parcelles à confirmer" : "Parcelle à confirmer",
    fact:
      doubt === "listing"
        ? `Une pièce de la vente désigne ${name(fromDocument)}, mais ${origin} désigne ${name(others)}.`
        : `${citation.text} : ${shortList(fromDocument.map(parcelName))}. La pièce indique ${formatSurface(references.documentAreaM2)}, le cadastre ${formatSurface(totalSurface(parcels))}.`,
    ask,
    documentUrl: citation.url,
  };
}

/** Le cadastre et la recherche d'adresse ont répondu : ne rien trouver dit alors quelque chose. */
function wasSearched({ checks }: LandReport["planning"]): boolean {
  const cadastre = checks.find((check) => check.key === "cadastre.parcels");
  const address = checks.find((check) => check.key === "geocode.address");
  return (
    cadastre !== undefined &&
    cadastre.status !== "unavailable" &&
    cadastre.status !== "not_checked" &&
    address?.status !== "unavailable"
  );
}

function describeMissingReference(
  planning: LandReport["planning"],
  document: LandSummaryContext["citingDocument"],
  fromSeller: string,
): ParcelDescription {
  const { cited, notFound = [] } = planning.references;
  const missing = missingReferences(planning);
  const count = notFound.length || cited;
  const plural = count > 1 ? "s" : "";
  const name = notFound.length
    ? `Parcelle${plural} ${shortList(notFound.map(parcelName))}`
    : `Parcelle${plural} citée${plural}`;
  const citation = citationOf(
    notFound.map(({ source }) => source),
    count,
    document,
  );
  const described = { title: name, documentUrl: citation.url };
  if (notFound.length && missing.absent.length === notFound.length) {
    return {
      ...described,
      title: `${name}, non retrouvée${plural} au cadastre`,
      fact: `${citation.text}.`,
      ask: `Section et numéro à vérifier auprès ${fromSeller}.`,
    };
  }
  const from = `auprès ${fromSeller}`;
  const unsearched = missing.not_searched.length;
  const ask = [
    ...ambiguousSentences(missing, from),
    ...(unsearched || !notFound.length
      ? [`Commune, section et numéro à vérifier ${from}.`]
      : missing.absent.length
        ? [`Section et numéro à vérifier ${from}.`]
        : []),
  ].join(" ");
  return {
    ...described,
    fact:
      unsearched === notFound.length
        ? `${citation.text}, mais la commune ou la référence reste à préciser : nous n’avons pas pu ${plural ? "les" : "la"} chercher au cadastre.`
        : [`${citation.text}.`, ...missingSentences(missing)].join(" "),
    ask,
  };
}

const MATCH_SOURCES: Record<LandParcel["match"], LandParcelReference["source"] | null> = {
  document_reference: "document",
  listing_reference: "listing",
  stored_reference: "stored",
  address_point: null,
};

/** D'où viennent les références : l'annonce, une pièce, ou la vente enregistrée. */
function citationOf(
  sources: (LandParcelReference["source"] | null)[],
  count: number,
  document: LandSummaryContext["citingDocument"],
): { text: string; link: string; url?: string | null } {
  const cited = count > 1 ? "Citées" : "Citée";
  const only = new Set(sources).size === 1 ? sources[0] : null;
  if (only === "listing") return { text: `${cited} dans l’annonce`, link: " et " };
  if (only === "document") {
    if (!document) return { text: `${cited} dans les pièces de la vente`, link: " et " };
    const { label, page, url } = document;
    return page === null
      ? { text: `${cited} dans ${label}`, link: " et ", url }
      : { text: `${cited} dans ${label}, page ${page}`, link: ", et ", url };
  }
  const origin = only === "stored" ? "du dossier de vente" : "de la vente";
  return {
    text: count > 1 ? `Références cadastrales ${origin}` : `Référence cadastrale ${origin}`,
    link: ", ",
  };
}

/** « Parcelle AB 12 · 640 m² au cadastre ». */
function identityOf(parcels: LandParcel[], family: PropertyFamily, probable?: "probable"): string {
  const names = shortList(parcels.map(parcelName));
  const total = totalSurface(parcels);
  const surface =
    total === null
      ? ""
      : family === "apartment"
        ? ` · ${formatSurface(total)} pour tout l’immeuble`
        : ` · ${formatSurface(total)} au ${parcels.length > 1 ? "total" : "cadastre"}`;
  if (parcels.length > 1) return `${parcels.length} parcelles : ${names}${surface}`;
  return `Parcelle ${probable ? "probable : " : ""}${names}${surface}`;
}

function parcelNotes(
  { planning }: LandReport,
  { propertyFamily }: LandSummaryContext,
  { seller, conditions }: Words,
): string[] {
  const { parcels, references } = planning;
  const several = parcels.length > 1;
  const notes: string[] = [];
  if (references.found < references.cited) {
    const missing = missingReferences(planning);
    notes.push(
      several
        ? `${parcels.length} parcelles retrouvées sur ${references.cited} citées. Ce qui suit ne porte que sur ces ${parcels.length} parcelles.`
        : `1 parcelle retrouvée sur ${references.cited} citées. Ce qui suit ne porte que sur cette parcelle.`,
      ...missingSentences(missing),
      ...ambiguousSentences(missing, `auprès ${seller.from}`),
    );
  }
  if (propertyFamily === "apartment") {
    notes.push(
      several
        ? "Ces parcelles sont celles de l’immeuble, pas celles du lot vendu."
        : "Cette parcelle est celle de l’immeuble, pas celle du lot vendu.",
    );
  }
  if (["parking", "other", "unknown"].includes(propertyFamily)) {
    notes.push(
      `${several ? "Les parcelles peuvent" : "La parcelle peut"} porter plusieurs lots : vérifiez lequel est vendu dans le ${conditions}.`,
    );
  }
  return notes;
}

/** La ligne « Urbanisme » : la zone en clair, la zone citée par l'annonce, le droit de préemption. */
function planningLine(
  ground: LandGround,
  zones: LandZone[],
  { propertyFamily, listingZone, venue }: LandSummaryContext,
): string {
  const described = new Map(
    zones.map((zone) => {
      const family = landZoneFamily(zone);
      return [zone.label, family && LAND_ZONE_FAMILY_TEXT[family]] as const;
    }),
  );
  const [[label, text] = [null, null]] = described;
  const parts: string[] = [];
  if (!label) {
    parts.push(
      propertyFamily === "land"
        ? "Constructibilité non vérifiée : demandez un certificat d’urbanisme à la mairie (comptez un à deux mois)."
        : "Zonage non vérifié.",
    );
  } else if (described.size > 1) {
    const names = [...described].map(([name, zone]) =>
      zone ? `${name} (${zone.adjective})` : name,
    );
    parts.push(`Plusieurs zones : ${listed(names)}.`);
  } else {
    parts.push(text ? `Zone ${label}, ${text.adjective} : ${text.hint}.` : `Zone ${label}.`);
  }
  // Seules les zones affichées comptent : une zone à peine présente, et tue ici, reste à vérifier.
  if (compareListingZone(listingZone, zones)?.matches === false) {
    parts.push(`L’annonce cite la zone ${listingZone} : à vérifier en mairie.`);
  }
  // « 04 » : droit de préemption urbain dans la couche d'information (le stationnement, dans les prescriptions).
  const preemption = ground.report.planning.constraints.filter(
    ({ kind, typeCode }) => kind === "information" && typeCode?.split("-")[0] === "04",
  );
  if (parcelsUnder(ground, preemption).length) {
    parts.push(
      venue === "court"
        ? "Droit de préemption : après l’audience, une collectivité peut parfois acheter le bien à votre place, au prix de la dernière enchère."
        : "Droit de préemption : une collectivité peut parfois acheter le bien à votre place.",
    );
  }
  return parts.join(" ");
}

type SourceGaps = ReturnType<typeof landSourceGaps>;

function nothingFound(
  { identified, parcels }: LandGround,
  gaps: SourceGaps,
  referenceUnread: boolean,
): LandSummary["nothingFound"] {
  if (gaps.every(({ gap }) => gap)) {
    return { title: "Vérification incomplète.", text: "Aucune des cartes utiles n’a pu être lue." };
  }
  if (referenceUnread || gaps.some(({ gap }) => gap)) {
    return {
      title: "Vérification incomplète.",
      text: `Rien de particulier dans les cartes qui ont répondu${identified ? "" : ", au point de l’adresse"}.`,
    };
  }
  return {
    title: `Rien de particulier dans les cartes lues pour ${parcels.length > 1 ? "ces parcelles" : "cette parcelle"}.`,
    text: "Cela ne prouve pas l’absence de risque. Lisez aussi l’état des risques, s’il figure dans les pièces, et visitez le bien.",
  };
}

/** « Non vérifié : inondation, argiles (source indisponible). Ce n'est pas une absence de risque. » */
function unverifiedLine(gaps: SourceGaps, unread: string[]): string | null {
  const byGap = new Map<string, string[]>();
  for (const { subject, gap } of gaps) {
    if (gap) byGap.set(gap, [...(byGap.get(gap) ?? []), subject]);
  }
  const groups = [
    ...unread,
    ...[...byGap].map(([gap, subjects]) => `${subjects.join(", ")} (${gap})`),
  ];
  if (!groups.length) return null;
  return `Non vérifié : ${groups.join(" ; ")}. Ce n’est pas une absence de risque.`;
}

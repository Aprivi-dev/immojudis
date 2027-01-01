import { affirmed, normalizeText, splitSentences } from "@/lib/analysis-text";
import { ANNEX, ANNEX_OR_EQUIPMENT, EQUIPMENT, LEASE, NOW, PREMISES } from "@/lib/lease-mention";

/**
 * Ce qu'un texte (annonce, champ de la source, extrait de pièce) constate de l'occupation du bien vendu.
 *
 * - « Libre » ne se lit que d'un état présent : un doute, une obligation, une promesse ou l'absence de
 *   bail seule n'en disent rien. C'est l'erreur la plus coûteuse pour un acheteur.
 * - Un mot nié, supposé, passé ou pris dans une clause générale n'est pas un constat.
 * - Une clause générale s'arrête devant un constat, et un « loué » mis en doute laisse au moins l'occupation
 *   « À confirmer » (`reported`) : ce que la lecture écarte ne rend jamais un bien « Libre »
 *   (`mentionsOccupation`).
 * - Dans un texte qui dit le bien libre, seule une phrase qui parle du bien vendu le contredit : ni le
 *   commerce du rez-de-chaussée, ni la copropriété, ni une annexe. Un commerce ne compte que vendu avec le
 *   bien libre (`soldShopInUse`).
 *
 * Les motifs lisent une proposition passée par `normalizeText` (sans accents ni apostrophes).
 */
export type OccupancyReading = {
  statuses: ("free" | "occupied" | "rented" | "to_confirm")[];
  leaseSignal: boolean;
  evictionSignal: boolean;
  /** Une location ou une occupation écrite sans être constatée (« serait loué », « si le bien est occupé »). */
  reported: boolean;
  /** L'occupant cité n'est pas un locataire. */
  withoutLease: boolean;
};

const globalPattern = (source: string) => new RegExp(source, "g");
/** Ce qui est relu avant et après un mot : au-delà, rien ne porte plus sur lui. */
const CONTEXT = 100;

/** « en cas d'occupation » suppose ; « en cas de carence d'enchères » ne parle que de la mise à prix. */
const IN_CASE = String.raw`cas(?!\s+(?:de\s+(?:carence|desertion)|d\s+encheres))`;

// --- « Libre » ---

/**
 * « libre de » ne dit l'occupation que suivi d'elle (premier motif) : « libre de toute
 * inscription » ou « libre d'hypothèque » parlent des charges du bien.
 */
const NOT_FREE_OF = String.raw`(?!-|\s+(?:de|du|d)\s)`;
/**
 * « part des logements vacants », « taxe sur les logements vacants » : une statistique de la
 * commune (lue par `demographic-analysis.ts`), pas l'occupation du bien.
 */
const NOT_STATISTIC = String.raw`(?<!\b(?:part|taux|nombre|taxe\s+(?:d\s+habitation\s+)?sur)\s+(?:de\s+|des\s+|les\s+)?)`;
/** Ce dont un bien se dit libre, avec la suite de l'énumération (« et de tout occupant »). */
const ALL = String.raw`(?:(?:de|d)\s+)?(?:tou(?:t|te|s|tes)\s+)?`;
const FREE_OF = String.raw`(?:occupations?|occupants?|locations?|locataires?|bail|baux)\b`;
const FREE_OF_LIST = String.raw`\b(?:libre|vide)s?\s+(?:de\s+tou(?:t|te|s|tes)\s+|d\s+|(?=de\s+(?:location|bail)))${ALL}${FREE_OF}(?:\s*(?:,|/|et/ou|et|ou|ni)\s*${ALL}${FREE_OF})*`;

// « libre », « vide » et « vacant » seuls disent aussi un accès, un parking visiteurs, un vide
// sanitaire ou un terrain vacant : ils ne comptent que dans une phrase d'occupation. Un texte qui
// n'en a pas reste « À confirmer ».
const FREE_PATTERNS = [
  FREE_OF_LIST,
  String.raw`${NOT_STATISTIC}\b(?!lieux)${PREMISES}\s+(?:(?:est|sont|actuellement|desormais)\s+){0,2}(?:libre|vide|vacante?)s?\b${NOT_FREE_OF}`,
  String.raw`\b(?:il|elle)s?\s+(?:est|sont)\s+(?:(?:actuellement|desormais)\s+)?libres?\b${NOT_FREE_OF}`,
  String.raw`\bvendue?s?\s+libres?\b${NOT_FREE_OF}`,
  // Champ de la source nommé d'après l'occupation (« occupation: Libre », « situationLocative:
  // LIBRE », « occupancy_status: vacant »). « free » ne compte que là : dans un texte, il dit aussi
  // l'opérateur Free (« fibre Orange, Free, SFR »).
  String.raw`(?:occup|locative)[\w.[\]]*\s*:\s*(?:libres?|free|vacant)\b`,
  String.raw`\b(?:inoccupee?|non\s+occupee?(?!\s+par))\b`,
].map(globalPattern);
/** « Libre de tout bail » ou « de tout locataire » dit l'absence de bail : le propriétaire peut y habiter. */
const FREE_OF_OCCUPATION = /\b(?:occupation|occupant)/;

/** Le propriétaire du bien vendu, sous les noms que lui donne une saisie. */
const OWNER = String.raw`(?:(?:co-?)?proprietaires?|(?:co-?)?indivisaires?|debit(?:eur|rice)s?|parties?\s+saisies?|saisie?s?|emprunteurs?|vendeurs?)(?:\s+saisie?s?)?`;
// --- Quel bien est loué, et par un bail en cours ? ---
// Mêmes règles que « Quel bien est loué » de `services/data-pipeline/src/occupancy_statements.py` ; phrases
// communes dans `services/data-pipeline/tests/fixtures/occupancy_statement_cases.json`.
const ANY_LEASE = String.raw`(?:bail|baux|contrats?\s+de\s+(?:location|bail))`;
const LET = String.raw`(?:louee?s?|donnee?s?\s+(?:a\s+bail|en\s+location)|${ANY_LEASE})\b(?:(?!\bet\b)[^.,;:]){0,60}`;
/** « bail portant sur le garage », « bail du parking ». */
const leaseOn = (premises: string) =>
  String.raw`\b${ANY_LEASE}\b(?:(?!\bloue)[^.,;:]){0,60}?\s(?:sur|concernant|relatif\s+(?:a|au|aux)|du|de\s+la|des)\s+(?:(?:le|la|les|l|une?|des)\s+)?${premises}\b(?!\s+(?:et|ou|d[eu]s?)\b)`;
const NEIGHBOUR_RENTAL = globalPattern(
  // « la maison voisine est louée » ; « voisine de la gare » situe le bien vendu.
  String.raw`\bvoisine?s?(?:\s+(?!(?:d[eu]s?|d|et)\s)\S+){0,4}?\s+(?:(?:fait|font)\s+l\s+objet\s+d\s+un\s+)?${LET}|` +
    leaseOn(String.raw`(?:\w+\s+)?voisine?s?`),
);
const DWELLING = String.raw`(?:logements?|appartements?|maisons?|studios?|pavillons?|villas?|chalets?|duplex|[tf]\d)`;
/** « loué avec l'appartement » : le logement vendu, pas celui du voisin, du dessus ou d'un tiers. */
const WITH_SOLD_DWELLING = String.raw`\s+avec\s+(?:(?:le|la|les|l|son)\s+)?${DWELLING}\b(?!\s+(?:voisin|mitoyen|du\s+(?:voisin|gardien|dessus|dessous)|d\s+(?:un\s+tiers|a\s+cote)))`;
/**
 * « le garage est loué » ; « l'appartement et le garage sont loués » parle aussi du logement, comme « loué avec
 * l'appartement ».
 */
const LET_WITH_DWELLING = String.raw`(?!louee?s?${WITH_SOLD_DWELLING})`;
const rentalOf = (things: string) =>
  globalPattern(
    String.raw`(?<!\b(?:et|avec|que)\s)\b(?:le|la|les)\s+(?:${things})(?:\s+(?!(?:et|ou)\b)\w+){0,2}?\s+(?:est|sont|fait|font)\s+(?:\w+\s+)?${LET_WITH_DWELLING}(?:l\s+objet\s+d\s+un\s+)?${LET}|` +
      leaseOn(`(?:${things})`),
  );
const ACCESSORY_RENTAL = rentalOf(ANNEX_OR_EQUIPMENT);
/** Sans bien principal dans le texte, l'annexe est le bien vendu. */
const EQUIPMENT_RENTAL = rentalOf(EQUIPMENT);
/** Ce qu'une annexe accompagne. « Garage dans un immeuble », « au sous-sol de l'immeuble » ne font que situer. */
const MAIN_PREMISES = String.raw`(?:${DWELLING}|local|locaux|terrains?|parcelles?|bureaux|boutiques?|magasins?|hangars?|entrepots?|(?<!\b(?:dans\s+(?:une?|le|la|l)|de\s+l)\s)(?:immeubles?|batiments?))`;
const MAIN_PREMISES_NAMED = new RegExp(
  String.raw`\b(?:${MAIN_PREMISES}|(?<!\b(?:immeuble|batiment|copropriete|bail)\s+a\s+)usage\s+d\s+habitation)\b`,
);
const SEPARATE_PREMISES = new RegExp(
  String.raw`\b(?:${MAIN_PREMISES}|${ANNEX}|lots?|etages?|rez[\s-]de[\s-]chaussee|dependances?)\b`,
);
const DWELLING_NAMED = new RegExp(String.raw`\b${DWELLING}\b`);

/** Le point de « M. X » ou de « 01.03.2020 » ne finit pas la phrase. */
const IN_SENTENCE = String.raw`(?:[^.;]|\.(?=\d)|(?<=\bmm?)\.)`;
/** Entre le bail et sa fin : ni négation, ni futur, ni loyer (« à terme échu »), ni autre bail. */
const LEASE_TO_ITS_END = String.raw`(?:(?!\b(?:pas|non|ni|ne|n|jamais|sans|si|etre|ser(?:a|ont|ait|aient)|loyers?|terme|loue\w*|bail|baux|contrats?|precedent|en\s+cours)\b)${IN_SENTENCE}){0,100}?`;
/**
 * Un bail dont le terme est passé court encore s'il est reconduit, renouvelé, prolongé, se poursuit, ou si le preneur
 * est toujours en place. La date seule ne prouve pas la fin.
 */
const NOT_CONTINUED = String.raw`(?!(?:(?!\b(?:pas|non|ni|n|jamais|sans)\b)${IN_SENTENCE}){0,80}?\b(?:tacite|reconduit|renouvele|proroge|prolonge|poursui|(?:toujours|encore|se\s+mainti\w+)\s+(?:en\s+place|dans\s+les\s+lieux)))`;
/** La fin s'accorde avec le bail : « taxes échues » ou « loyers échus » n'en sont pas une. */
const endedLease = (lease: string, plural: string) =>
  String.raw`\b${lease}\b${LEASE_TO_ITS_END}\b(?:(?:resilie|caduc|caduque|declare${plural}\s+nul)${plural}\b|pris\s+fin\b|(?:echu${plural}|arrive${plural}\s+a\s+(?:son|leur)\s+terme|(?:a|ont|ayant|est|sont|etant|desormais)\s+(?:expire|termine)${plural}|` +
  // « le bail expire le 30 juin » court encore ; « expiré » s'écrit « a expire » (`normalizeStatement`).
  String.raw`expire(?!\s+(?:le|la|au|en|dans|a|fin|bientot|prochainement|\d)))\b${NOT_CONTINUED})`;
const ENDED_LEASE = globalPattern(
  `${endedLease(String.raw`(?:bail|contrat\s+de\s+(?:location|bail))`, "")}|${endedLease(String.raw`(?:baux|contrats\s+de\s+(?:location|bail))`, "s")}`,
);
/** « ancien bail …, moyennant un loyer de … » : le loyer est celui de l'ancien bail. */
const NO_LEASE_YET_OR_ANY_MORE = globalPattern(
  String.raw`\b(?:anciens?|precedents?|(?:projets?|promesses?)\s+(?:de|d\s+un))\s+${ANY_LEASE}\b(?:(?:(?!\b(?:loue|bail|baux))${IN_SENTENCE}){0,100}?\bloyers?\b(?:\s+(?!\d)\w+){0,2})?|\b(?:anciennement|precedemment|auparavant|autrefois|jadis)\s+louee?s?\b`,
);
const NEW_LEASE = String.raw`\bnouveau\s+bail\s+a\s+ete\s+(?:consenti|conclu|signe)\b`;
/** Loué malgré la fin d'un bail : « toujours loué malgré un bail résilié », « … et un nouveau bail a été consenti ». */
const LET_AFTER_THE_END = new RegExp(
  String.raw`(?<!\betai(?:t|ent)\s)\b(?:toujours|encore)\s+loue|\blouee?s?\s[^.,;:]{0,100}?\bmalgre\b|${NEW_LEASE}`,
);
/** Ce qui désigne le bail fini, entre « bail » et son verbe : rien (« ce bail »), « commercial », « du 3 mai 2019 ». */
const LEASE_NAME = new RegExp(
  String.raw`^${ANY_LEASE}(?:\s+(?:d\s+habitation|verbal|ecrit|meuble))?(?<business>\s+(?:commercia|professionnel|rura)\w+)?(?<name>(?:\s+(?!(?:a|ont|est|sont|ayant|etant|avait|avaient|cour\w+|jusqu|expirant|(?:resilie|echu|caduc|declare)\w*)\b)[^\s,;:]+){0,8})`,
);
/** La phrase normalisée, où « expiré » et « terminé » ne se confondent pas avec le présent (« expire », « se termine »). */
const normalizeStatement = (sentence: string): string =>
  normalizeText(sentence.replace(/(?<!\p{L})(?:expir|termin)és?(?!\p{L})/giu, "a $&"));

/** `before` : la phrase jusqu'au bail ; `clause` : sa dernière proposition. */
type EndedLease = { before: string; clause: string; business: boolean; name: string };
/** Tient la place d'un bail fini. */
const ENDED_MARK = "¤";

/** La phrase où une marque remplace les baux finis, et le premier d'entre eux. */
function withoutEndedLeases(sentence: string): { current: string; ended: EndedLease | null } {
  const [first] = sentence.matchAll(ENDED_LEASE);
  if (!first) return { current: sentence, ended: null };
  const before = sentence.slice(0, first.index);
  const { business, name } = LEASE_NAME.exec(first[0])?.groups ?? {};
  return {
    current: sentence.replace(ENDED_LEASE, ` ${ENDED_MARK} `),
    ended: {
      before,
      clause: before.slice(Math.max(...[...",;.("].map((mark) => before.lastIndexOf(mark))) + 1),
      business: Boolean(business),
      name: name?.trim() ?? "",
    },
  };
}

/**
 * Vrai si le bail fini est celui de la location que dit `rental`, écrite avant lui, et non celui d'un bien que nomme
 * `own` (la phrase du bail ; dans la phrase de la location, sa proposition).
 */
function isLeaseOf({ business, name }: EndedLease, rental: string, own: string): boolean {
  if (SEPARATE_PREMISES.test(own) || (business && DWELLING_NAMED.test(rental))) return false;
  return !name || rental.includes(name.split(" ").at(-1) ?? "");
}

/** Tournures réécrites dans les mots que lisent les motifs. */
const RESTATED: [RegExp, string][] = [
  // « Occupation : par le propriétaire » ; sans « par », le champ entier : « propriétaire à contacter » n'occupe pas.
  [
    new RegExp(
      String.raw`(^|,\s*)(?:(?:statut|etat|situation|mode)\s+d\s+)?occupation\s*:\s*(?:par\s+(?:(?:le|la|les|son|sa|ses|leurs?)\s+)?${OWNER}\b(?!\s+(?:voisin|d[eu]s?\b|d\s))|(?:(?:le|la|les)\s+)?${OWNER}(?=\s*[.;]?$))`,
    ),
    "$1occupe par le proprietaire",
  ],
  [
    new RegExp(
      String.raw`\b(?=ne?\s)(?<!\b(?:${ANNEX_OR_EQUIPMENT})\b[^,]{0,100})(?:ne|n)\s+(?:est|sont)\s+(?:pas|plus)\s+(?:(?:encore|actuellement)\s+)?libres?\s+(?!(?:\S+\s+){0,6}occup)de\s+(?:toute?s?\s+)?(?:locations?|locataires?|bail|baux)\b`,
    ),
    "est loue",
  ],
];
const restated = (sentence: string): string =>
  RESTATED.reduce((text, [pattern, words]) => text.replace(pattern, words), sentence);

/** « ne sont pas libres », « n'est plus vacant », « ne sera libre qu'après », « non libre ». */
const FREE_WORD = String.raw`(?:(?:libre|vacante?|inoccupee?)s?\b(?:${NOT_FREE_OF}|(?=\s+(?:d|de\s+toute?s?)\s+occup))|vides?(?=\s+(?:d|de\s+tou\w+)\s+occup))`;
const NOT_FREE_PATTERNS = [
  String.raw`\b(?:${PREMISES}|il|elle|ils|elles)\s+(?:ne|n)\s+(?:est|sont|sera|seront|etai(?:t|ent))\s+(?:\S+\s+){0,2}?(?:pas|plus)\s+(?:(?:encore|actuellement|vendue?s?)\s+){0,2}${FREE_WORD}`,
  String.raw`\b(?:ne|n)\s+(?:est|sont|sera|seront)\s+${FREE_WORD}(?=\s+(?:\S+\s+){0,3}qu\b)`,
  String.raw`(?:^|\b${PREMISES}\s+|:\s*)(?:est\s+|sont\s+)?non\s+libres?\b(?:${NOT_FREE_OF}|(?=\s+(?:d|de\s+toute?s?)\s+occup))`,
  // Avec son complément, « libre » n'a plus besoin de son sujet : « le bien objet de la vente n'est pas libre d'occupation ».
  String.raw`\b(?:ne|n)\s+(?:est|sont)\s+(?:pas|plus)\s+(?:(?:encore|actuellement)\s+)?libres?(?=\s+(?:de\s+(?:toute?s?\s+)?(?:locations?|locataires?|bail|baux)\s*(?:,|et|ou|ni)\s*)?(?:de?\s+)?(?:toute?s?\s+)?occupa)`,
].map(globalPattern);

/** Avant « libre », dans la même proposition : promesse, obligation, apparence, vérification à faire. */
const NOT_ESTABLISHED = new RegExp(
  [
    String.raw`\b(?:devr\w+|doi(?:t|vent)|pou(?:v|rr)\w+|peu(?:t|vent)|serai(?:t|ent)|soi(?:t|ent)|semble\w*|parai\w+|presume\w*|pretend\w*|suppose\w*|repute\w*|garanti\w*)\b`,
    String.raw`\b(?:rend\w*|remett\w+|remise|restitu\w+|delivr\w+|liber\w+|laiss\w+|engag\w+|oblig\w+|tenue?s?\s+de|charge\s+de)\b`,
    String.raw`\b(?:si|s\s+ils?|des\s+qu\w*|lorsqu\w*|quand|jusqu\w*|une\s+fois|en\s+${IN_CASE}|a\s+compter\s+du\s+jour|condition|hypothese|sauf)\b`,
    String.raw`\b(?:confirmer|verifier|etablir?|determiner|affirmer|preciser)\b`,
    String.raw`\b(?:ne|n)\s.*\bque?\b`,
  ].join("|"),
);
/** « sera libre au 1er janvier » : pas encore. « Sera vendu libre » dit ce que la vente livre. */
const TO_COME = /\b(?:sera|seront)\s+(?:(?!vendu)\S+\s+)?$/;
/** Après : « libre jusqu'en 2023 », « libre au 1er mars », « libre à compter du paiement ». */
const FREE_LATER =
  /^[^,;]*\b(?:jusqu|une\s+fois|des\s+qu|sous\s+reserve|en\s+apparence|a\s+(?:compter|partir)\s+d|au\s+\d+(?:er)?\s+(?:janv|fev|mars|avr|mai|juin|juil|aout|sept|oct|nov|dec))/;
/** « libre après libération » : à venir, sauf si l'événement est accompli (« après l'expulsion réalisée »). */
const FREE_AFTER = /^[^,;]*?(?<!\bd\s)\bapres\b([^,;]*)/;
/**
 * « après l'expulsion prévue en 2023 » : l'année passée ne prouve pas que l'événement a eu lieu. « Menée comme
 * prévu », « en 2022 avec travaux prévus » ne disent pas l'événement prévu.
 */
const PLANNED =
  /^(?:(?!\b(?:comme|avec|(?:19|20)\d\d)\b).)*\b(?:prevue?s?|programmee?s?|envisagee?s?)\b/;
const DONE = /\b(?:realisee?s?|effectuee?s?|intervenue?s?|deces)\b/;
/** « libre de toute occupation : non ». */
const FREE_DENIED = /^\s*:\s*(?:non|faux|0)\b/;
/** « libre sauf le rez-de-chaussée occupé par… » : libre en partie seulement. */
const FREE_EXCEPT =
  /^[^;]*\b(?:sauf|hormis|excepte|a\s+l\s+exception)\b[^;]*\b(?:occupee?s?|louee?s?)\b/;
const ACCESSORY = new RegExp(String.raw`\b(?:${ANNEX_OR_EQUIPMENT})\b`);
const LET_WITH_IT = new RegExp(`^${WITH_SOLD_DWELLING}`);

// --- Loué, occupé ---

/** Désignation d'un bail : « Bail », « Bail commercial », « Contrat de bail d'habitation ». */
const LEASE_DESIGNATION = String.raw`(?:contrat\s+de\s+)?${LEASE}`;
/** « loyer estimé », « loyer potentiel », « loyer envisageable » : aucun loyer n'est encaissé. */
const NOT_ESTIMATED = String.raw`(?!.{0,80}\b(?:estim|potentiel|envisag|possible|esper|previsionnel|theorique|de\s+marche))`;
// « bail » et « loyer » dans une phrase disent aussi un bail passé ou absent (« bail à construction
// expiré », « aucun bail annexé ») ou un loyer estimé (« loyer de marché estimé », « loyer
// potentiel ») : ils ne comptent que dans une phrase de location en cours, ou seuls comme désignation
// d'un bail (texte, valeur d'un champ, pièce du dossier). Un texte qui n'en a pas reste « À confirmer ».
const RENTED_PATTERNS = [
  // « sera loué » annonce une location, il ne la constate pas.
  String.raw`(?<!\bser(?:a|ont)\s+)\blouee?\b`,
  String.raw`\blocataire\b`,
  // Champ de la source nommé d'après l'occupation ou le bail, dont la valeur est un bail
  // (« bail: Bail commercial ») ou un locataire (« occupancy: tenant »). « tenant » ne compte que
  // là : dans un texte français, il dit « en tenant compte de ».
  String.raw`(?:occup|locative|bail)[\w.[\]]*\s*:\s*(?:${LEASE_DESIGNATION}|tenant)\b`,
  String.raw`\b${LEASE}\s+en\s+cours\b`,
  String.raw`\b(?:suivant|selon|en\s+vertu\s+d\s+un|titulaire\s+d\s+un|(?<!\bser(?:a|ont)\s+)donnee?s?\s+a)\s+bail\b`,
  // Loyer chiffré : « loyer mensuel de 650 € », « loyer actuel : 520 € », « loyer 500 euros ».
  String.raw`\bloyers?\s+(?:(?:mensuel|annuel|trimestriel|actuel)s?\s+)?(?:de\s+|:\s*)?\d${NOT_ESTIMATED}`,
  String.raw`\bloyers?\s+(?:percus?|encaisses?|payes?|regles?|verses?|en\s+cours)\b`,
  String.raw`\bmoyennant\s+(?:un\s+)?loyer\b${NOT_ESTIMATED}`,
  String.raw`\brented\b`,
  String.raw`\blease\b`,
].map(globalPattern);

/**
 * « Bail d'habitation du 1er mars 2020 au profit de… » : la sorte du bail est écrite, et rien d'autre que sa date ou
 * sa signature ne la sépare du preneur.
 */
const LEASE_HOLDER = [
  globalPattern(
    String.raw`\b(?=bail\s)${LEASE}(?<!\bbail)(?:\s+a\s+ete)?(?:\s+(?:consenti|conclu|signe))?(?:\s+(?:en\s+date\s+)?(?:du|le)\s+\d\S*(?:\s+[a-z]+\s+\d{4})?)?\s+au\s+(?:profit|benefice)\s+d`,
  ),
];
const OTHER_PREMISES = new RegExp(String.raw`\b(?:voisin\w*|mitoyen\w*|${ANNEX_OR_EQUIPMENT})\b`);
/** Un bail repris après un autre : il contredit aussi un bien dit libre. */
const NEW_LEASES = [globalPattern(NEW_LEASE)];
/** Le preneur du dernier bail est parti ; « l'ancien locataire a quitté les lieux » ne dit rien du nouveau. */
const HOLDER_LEFT = [
  globalPattern(
    String.raw`(?<!\bpremiere?s?\s)\b(?:locataires?|preneurs?|occupants?|ils?|elles?)\s+(?:a|ont)\s+(?:quitte|libere)\s+(?:les\s+lieux|le\s+(?:bien|logement)|la\s+maison|l\s+appartement)\b`,
  ),
];
/** Le preneur est parti ou s'en va : le bail à son profit ne suffit plus. */
const HOLDER_LEAVING = /\b(?:conge|(?:a|ont)\s+(?:quitte|libere))\b/;

/** Un texte qui n'est que la désignation d'un bail (« Bail commercial. »). */
const LEASE_ONLY = new RegExp(String.raw`^${LEASE_DESIGNATION}\s*\.?$`);

/** « occupé par un grand séjour », « occupée au sol » : la distribution du bien, pas un occupant. */
const NOT_ROOMS = String.raw`(?!\s+(?:au\s+sol|(?:en\s+partie\s+)?par\s+(?:(?:une?|des|deux|trois|quatre|la|le|les|l)\s+)?(?:(?:grande?s?|vastes?|petite?s?|belles?|beaux?|anciens?|ancienne)\s+)?(?:pieces?|chambres?|cuisines?|sejours?|salons?|garages?|caves?|greniers?|dressings?|placards?|buanderies?|chaufferies?|celliers?|jardins?|terrasses?|piscines?|hangars?|escaliers?|etangs?|voirie))\b)`;

const SQUATTED = String.raw`(?<!\banti[\s-]|\bete\s+)\bsquattee?\b`;
const OCCUPIED_PATTERNS = [
  String.raw`\boccup(?:ee?|ante?|ants)\b${NOT_ROOMS}`,
  // « Les lieux sont occupés par la partie saisie » ; les autres pluriels parlent souvent d'autres biens.
  String.raw`\b(?:les\s+(?:lieux|biens)|ceux-ci)\s+(?:sont|etaient|etant)\s+(?:(?:actuellement|encore|toujours)\s+)?occupes(?=\s+sans\s+droit|\s+par\s+(?:le|la|les|l|son|sa|ses|leurs?|m|mme|monsieur|madame|une?)\b(?!.{0,60}\bvoisin))${NOT_ROOMS}`,
  String.raw`\bpresence\s+(?:d\s+|de\s+|des\s+)(?:un\s+|une\s+)?(?:occupants?|locataires?|habitants?|personnes?)\b`,
  String.raw`(?<!\b(?:quartier|secteur|zone)\s+)\bhabite\b`,
  SQUATTED,
].map(globalPattern);

const STILL = String.raw`(?:(?:encore|toujours|actuellement)\s+)?`;
/** Quelqu'un vit sur place : dit de l'habitant, jamais du reste de l'immeuble. */
const PRESENCE_PATTERNS = [
  String.raw`(?<!\bn\s+)\by\s+(?:reside|demeure|habite|vi(?:t|vent)|maintien(?:t|nent))(?:nt)?\b(?!\s+(?:pas|plus))`,
  String.raw`\b(?:reside|demeure|habite|vi(?:t|vent)|maintien(?:t|nent)|occupe)(?:nt)?\s+(?:(?:encore|toujours|actuellement|personnellement)\s+)?(?:dans\s+)?(?:les\s+lieux|le\s+(?:bien|logement)|la\s+maison|l\s+appartement)\b`,
  String.raw`(?<!\bdont\s+(?:l[ae]s?|l)\s+)\b${OWNER}\s+${STILL}(?:reside|demeure|habite|vi(?:t|vent))(?:nt)?\s+${STILL}sur\s+place\b`,
  String.raw`\bdeclar\w+\s+(?:y\s+)?occuper\b`,
  String.raw`\b(?:locataires?|occupants?|squatteurs?|debiteurs?)\s+(?:est|sont)\s+${STILL}dans\s+les\s+lieux\b`,
  String.raw`\b(?:debit\w+|saisie?s?|proprietaires?|locataires?)\s+${STILL}occupant\s+${STILL}(?:les\s+lieux|le\s+(?:bien|logement)|la\s+maison|l\s+appartement)\b`,
].map(globalPattern);

/** « l'adjudicataire qui y réside », « le gardien occupe le logement » : pas l'occupant du bien vendu. */
const NOT_OCCUPANT =
  /\b(?:adjudicataire|acquereur|acheteur|toute\s+personne|gardien\w*|concierge|syndic|quelqu\s+un)\b/;
/** « habite la maison voisine », « occupe le bien au moins cinq ans » : un autre bien, une condition. */
const NOT_THIS_PRESENCE =
  /^\s+(?:voisin|mitoyen|d\s+a\s+cote|d\s+en\s+face|au\s+moins|pendant\s+(?:au\s+moins|une\s+duree))/;
/** « le saisi qui se maintient dans les lieux est redevable… » : une règle, pas une personne rencontrée. */
const RULE_SUBJECT =
  /\b(?:debiteurs?|saisie?s?|occupante?s?|proprietaires?|locataires?|celui|personnes?)\s+qui\s+(?:(?:se|s|y|ne)\s+)*$/;
const RULE_VERB =
  /\b(?:(?:est|sont|sera|seront|reste|demeure)\s+(?:redevables?|tenue?s?|expuls\w+)|perd\w*|devr\w+|doi(?:t|vent)|peu(?:t|vent)|pourr\w+|encour\w+)\b/;

/** Ce qui contredit « libre » dans le même texte, une fois établi que la phrase parle du bien. */
const RENTED_CONTRADICTIONS = [
  String.raw`(?<!\bser(?:a|ont)\s+)\blouee?s?\b`,
  String.raw`\blocataires?\s+(?:(?:est|sont)\s+)?en\s+place\b`,
  String.raw`\bdonnee?s?\s+a\s+bail\b`,
  String.raw`\b${LEASE}\s+en\s+cours\b`,
].map(globalPattern);
const OCCUPIED_CONTRADICTIONS = [
  String.raw`\boccupee?s?\b${NOT_ROOMS}`,
  String.raw`\bhabitee?s?\b`,
  SQUATTED,
].map(globalPattern);

/** Occupant qui n'est pas un locataire : le propriétaire, le débiteur saisi ou un occupant sans titre. */
const OCCUPIED_WITHOUT_LEASE =
  /\bsans\s+droit\s+ni\s+titre\b|\bsquatt|\boccupee?s?\s+par\s+(?:(?:le|la|les|son|sa|ses|leurs?|l)\s+)?(?:proprietaires?|debiteurs?|debitrices?|saisie?s?|partie\s+saisie)\b/;

const EVICTION_PATTERNS = [
  String.raw`\bexpulsion\b`,
  String.raw`\bliberation\b`,
  String.raw`\bdelai\s+de\s+sortie\b`,
  String.raw`\bcommandement\s+de\s+quitter\b`,
  String.raw`\bmaintien\s+dans\s+les\s+lieux\b`,
].map(globalPattern);

/** Doute sur le bail : il porte sur tout le texte (« Loué. Bail non produit. »). */
const LEASE_DOUBT = /\babsence\s+de\s+bail\b|\bbail\s+non\s+(?:produit|communique)\b/;
/** Autre doute : il ne porte que sur sa phrase (« Surface à confirmer. »). */
const SENTENCE_DOUBT =
  /\ba\s+confirmer\b|\bnon\s+(?:renseigne|precise|stabilise|communique)\b|\binconnu\b/;

// --- Ce qui retire à un mot sa valeur de constat ---
// `lease-mention.ts` écarte toute phrase qui porte un mot de doute, où qu'il soit : il n'écrit une alerte
// que sûr de lui. Ici, pour « loué » et « occupé », le doute doit porter sur le mot lu : « loué,
// l'adjudicataire fera son affaire du bail » reste un bien loué.

/** Rien ne nie ce qui suit : la règle commune, posée à la fin du texte qui précède le mot. */
const NOT_DENIED = affirmed(/$/);
/** Négations que la règle commune ne lit pas : portées par le verbe ou le sujet, à distance du mot. */
const DENIED_FAR = new RegExp(
  [
    // « n'est plus », « ne sont pas actuellement », « ne peuvent plus être »
    String.raw`\b(?:ne|n(?!\s*°))\s+(?:\S+\s+){0,3}?(?:pas|plus|point|jamais|ni|aucune?)\s+(?:(?:ete|encore|actuellement|desormais|deja|vendue?s?|donnee?s?|etre|a|de|d|une?|ni)\s+){0,4}$`,
    String.raw`\b(?:jamais|personne\s+n)\s+$`,
    // « aucun logement loué », « aucun locataire ou occupant »
    String.raw`\b(?:aucune?|sans|pas\s+de)\s+(?:(?:autre|logement|lot|bien|appartement|locataires?|occupants?|bail|ou)\s+){1,3}$`,
    // « aucun des logements n'est loué »
    String.raw`\baucune?\s+(?:\S+\s+){1,4}(?:ne|n)\s+(?:est|sont|soit)\s+$`,
  ].join("|"),
);
/** « occupant : néant », champ rempli par la négative ; « occupé par personne ». */
const DENIED_AFTER =
  /^\s*:\s*(?:non|neant|aucune?|sans|false|0)\b|^\s+(?:par|a)\s+personne\b(?!\s+age)/;

/**
 * « Ascenseur : non Loué : oui », « Parking : sans Locataire : M. X » : dans un tableau mis à plat, « non »
 * est la valeur du champ qui précède.
 */
const PREVIOUS_FIELD = /\b(?:non|sans)\s+$/;
const FIELD_VALUE = /^\s*:\s*\S/;
const FIELD_NOUN = /^(?:bail|loyer)/;

/** « pouvant être », « à être », « soit », « si » : une possibilité, pas un état. */
const SUPPOSED_BEFORE = new RegExp(
  [
    String.raw`\b(?:pou(?:v|rr)\w+|peu(?:t|vent)|devr\w+|doi(?:t|vent)|susceptibles?\s+d|cesse\s+d|destinee?s?\s+a|pour|afin\s+d|a|condition\s+d)\s+etre\s+(?:\S+\s+){0,2}$`,
    String.raw`\b(?:soi(?:t|ent)|eventuel(?:le)?s?)\s+$`,
    String.raw`\b(?:si|s\s+ils?|lorsqu\w*|une\s+fois|(?:en|au|le)\s+${IN_CASE}|tant\s+qu\w*|au\s+motif)\b[^:]*$`,
    String.raw`\b(?:hypothese|garanti(?:t|r|ssent|e\s+que))\b`,
    String.raw`\b(?:facilement|aisement|rapidement)\s+$`,
  ].join("|"),
);
/** « Une fois rénové, il serait loué » : un projet, pas une location rapportée. */
const PROJECT_BEFORE = /\b(?:une\s+fois|apres\s+(?:travaux|renovation)|si)\b/;
/** « serait loué », « semble occupé » : pas un constat, mais assez pour ne plus afficher « Libre ». */
const REPORTED_BEFORE =
  /\b(?:serai(?:t|ent)|semble(?:nt)?(?:\s+t\s+il)?(?:\s+etre)?|parai\w+(?:\s+etre)?)\s+(?:\S+\s+)?$/;
const SUPPOSED_AFTER =
  /^(?:\s+\S+){0,3}\s+(?:eventuel(?:le)?s?|cas\s+echeant|s\s+il\s+y\s+a\s+lieu)\b/;
/** « tout occupant » : une clause générale ; « le tout occupé » dit l'ensemble vendu. */
const ANYONE_BEFORE = /(?<!\ble\s)\btou(?:t|s)\s+(?:autres?\s+)?$/;

/** Occupation finie : « ancien locataire », « anciennement occupé », « le locataire a quitté les lieux ». */
const ENDED_BEFORE =
  /\b(?:ex|ancien(?:ne)?s?|precedent(?:e)?s?|dernier(?:e)?s?|anciennement|precedemment|auparavant|autrefois|jadis)\s+$/;
const ENDED_AFTER =
  /^(?:\s+\S+){0,2}\s+(?:(?:a|ont|ayant)\s+(?:quitte|libere|restitue|rendu|ete\s+expulse)|(?:est|sont)\s+parti)|^\s+(?:autrefois|jadis|par\s+le\s+passe)\b/;
/** « les maisons voisines sont occupées » : un autre bien que celui de la vente. */
const NEIGHBOUR_BEFORE = /\bvoisine?s?\s+(?:\S+\s+){0,3}$/;

/** « n'habite plus les lieux », « n'y réside pas » : la négation entoure le verbe ; « n'occupe plus que l'étage » occupe. */
const VERB_DENIED_BEFORE = /\b(?:ne|n)\s+(?:y\s+)?$/;
const VERB_DENIED_AFTER = /^(?:nt)?\s+(?:pas|plus|jamais)\b(?!\s+qu?e?\b)/;

const DOUBT_BEFORE = [DENIED_FAR, SUPPOSED_BEFORE, ANYONE_BEFORE, ENDED_BEFORE, NEIGHBOUR_BEFORE];
const DOUBT_AFTER = [DENIED_AFTER, SUPPOSED_AFTER, ENDED_AFTER];

/**
 * L'imparfait reste un constat (« était occupé lors de la visite »), sauf si le même texte dit le bien
 * libre aujourd'hui. « Sera vendu libre » ne le dit pas : la visite l'emporte.
 */
const WAS = /\b(?:etai(?:t|ent)|avai(?:t|ent)\s+ete)\b/;
/** « a été louée jusqu'en 2023 », « a été occupé pendant dix ans », « a longtemps été loué » ; « louée jusqu'en 2027 » est une location en cours. */
const HAS_BEEN = /\b(?:a|ont)\s+ete\s+(?:\S+\s+)?$/;
const LONG_BEEN = /\b(?:a|ont)\s+longtemps\s+ete\s+$/;
const UNTIL = /\b(?:jusqu|pendant\b)/;
const isOver = (before: string, after: string): boolean =>
  LONG_BEEN.test(before) || (HAS_BEEN.test(before) && UNTIL.test(after));

// --- Découpage ---

const OCCUPANT = String.raw`(?:(?:le|la|les|l|son|sa|ses|leurs?|une?)\s+)?(?:debit\w+|saisie?s?|partie\s+saisie|proprietaires?|locataires?|vendeu\w+|mm?|mme|mlle|monsieur|madame|tiers|squatt\w+|famille|fils|fille|preneur|societe)`;
/**
 * Location ou occupation affirmée au présent du bien, assez nette pour valoir au milieu d'une clause ou d'une
 * hypothèse : « le bien étant occupé par… », « appartement loué 620 € », « le locataire en place ».
 */
const PRESENT_FACT = new RegExp(
  [
    String.raw`\b(?:${PREMISES}|ils?|elles?|ce(?:lui|lle|ux|lles)-ci|lequel|laquelle)\s+(?:(?!(?:si|voisine?s?)\s)[^\s,;:]+\s+){0,4}?(?:est|sont|etant|etai(?:t|ent))\s+${NOW}*(?:occup|lou|habit)ee?s?\b${NOT_ROOMS}`,
    String.raw`\b(?:(?:${PREMISES}|lequel|laquelle)\s+)?${NOW}(?:occup|lou|habit)ee?s?\b`,
    String.raw`\b(?:${PREMISES}\s+)?occupee?s?\s+${NOW}*par\s+${OCCUPANT}\b`,
    String.raw`\b(?:${PREMISES}\s+)?(?<!\bser(?:a|ont)\s+)louee?s?\s+(?:\d|(?:a|depuis|moyennant)\s)`,
    String.raw`\b(?:debit\w+|saisie?s?|proprietaires?|locataires?)\s+${NOW}*occupant\s`,
    String.raw`\b(?:debit\w+|saisie?s?|proprietaires?|vendeurs?|locataires?)\s+qui\s+${NOW}*(?:occupe|habite)(?:nt)?\b`,
    String.raw`\blocataire\s+(?:est\s+)?${NOW}*en\s+place\b`,
    String.raw`\b${LEASE}\s+en\s+cours\s+consenti\b`,
    String.raw`\btitulaire\s+d\s+un\s+${LEASE}\b`,
    String.raw`\by\s+(?:reside|demeure|habite)(?:nt)?\b`,
  ].join("|"),
  "g",
);
/** Ce que l'acquéreur prend à sa charge, quelle que soit l'occupation réelle. */
const GENERAL_CLAUSE =
  /\b(?:(?:fer\w+|faire|fait|faisant)\s+(?:son|leur)\s+affaire|poursuivr\w+)\b/;
/** Le constat qui suit est lui-même une hypothèse : « … si le bien est occupé », « … si, au jour de la vente, … ». */
const SUPPOSED_FACT = new RegExp(
  String.raw`\b(?:(?:si|s|lorsqu\w*|quand|(?:en|au|le)\s+${IN_CASE}|tant\s+qu\w*|au\s+motif|(?<!\ble\s)tou(?:t|s))\b[^,]*|si\s*,[^,]*,[^,]*)$`,
);
/** « … : a) Si l'immeuble est loué, … », « En cas d'occupation, … » : toute la phrase dépend de l'hypothèse. */
const CONDITIONAL_SENTENCE = new RegExp(
  String.raw`^(?:[^:]*:\s*)?(?:[a-z0-9]{1,2}\s*[).]\s*|[-•*–]\s*)?(?:(?:en|au|dans\s+le|pour\s+le)\s+${IN_CASE}\s+(?:d|ou)|si\s|s\s+ils?\s|dans\s+l\s+hypothese|lorsqu|tant\s+qu)[^,]*`,
);
/** « Le bien est-il loué ? », « Qui occupe ? » ; « T2 loué 450 €. Une question ? » n'interroge pas sur le bail. */
const INTERROGATIVE =
  /\b(?:est|sont|t|sera|seront)[\s-](?:ils?|elles?|ce)\b|^(?:qui|que|quel\w*|comment|combien|quand|pourquoi|ou)\b/;
/** « Les lots 5 et 6, non compris dans la vente, sont loués » ; « charges non comprises » n'exclut aucun lot. */
const SEPARATE_LOT = String.raw`(?:lots?|biens?|appartements?|logements?|maisons?|local|locaux|terrains?|parcelles?|garages?|caves?|parkings?|dependances?)\b`;
const OUT_OF_SALE = new RegExp(
  String.raw`\b${SEPARATE_LOT}(?:(?!\b(?:${SEPARATE_LOT}|mobilier|meubles?|equipements?|materiels?|cuisines?|vehicules?|stocks?|fonds)\b)[^,:]){0,60},?\s+(?:(?:est|sont)\s+)?(?:non\s+comprise?s?\s+(?:dans|a)\s+la\s+(?:presente\s+)?vente|hors\s+(?:de\s+la\s+)?vente(?!\s+d))\b`,
);
/** Un bien qui a son propre sujet après l'exclusion : « …, l'appartement est loué ». */
const OWN_SUBJECT = new RegExp(String.raw`,\s+(?:(?:le|la|les|l)\s+)?${PREMISES}\b`);
/** « vendu libre ou occupé » : les deux issues sont laissées ouvertes. */
const EITHER_WAY =
  /\b(?:(?:libre|vide|vacant|inoccupe)e?s?(?:\s+de\s+toute\s+occupation)?\s*,?\s+ou\s+(?:occupe|loue)e?s?|(?:occupe|loue)e?s?\s+ou\s+(?:libre|vide|vacant|inoccupe)e?s?)\b/g;
/** « , le cas échéant » reste avec ce qu'il nuance. */
const TRAILING_DOUBT = /,\s*(?=(?:le\s+cas\s+echeant|s\s+il\s+y\s+a\s+lieu|eventuel))/g;
/** Entre deux propositions ; l'énumération « libre de toute location et occupation » n'est pas coupée. */
const CLAUSE_BREAK = new RegExp(
  String.raw`,\s+(?!(?:(?:de|d)\s+)?(?:tou(?:t|te|s|tes)\s+)${FREE_OF})|\s*[()]\s*|\s+(?:mais|puis)\s+|` +
    String.raw`\s+et\s+(?!${ALL}${FREE_OF})`,
);

/** Une ligne qui attend sa suite : le retour à la ligne vient de la mise en page, pas de l'auteur. */
const UNFINISHED =
  /(?:,|\b(?:de|du|des|d|l|le|la|les|un|une|a|au|aux|et|ou|ni|par|pour|en|sur|sous|avec|dans|que|qui|ne|n|pas|plus|non|sans|jamais|est|sont|etre|ete|etait|etaient|sera|seront|serait|soit|si|bien|biens|lieux|rendue?s?|remise?s?|livree?s?|vendue?s?|laissee?s?|devra|doit|toute?|tous|aucune?))$/;
/** Au-delà, une ligne est coupée par la largeur de la page. */
const SHORT_LINE = 60;

/** « Parking : non » : la valeur finit le champ, même quand le champ suivant est sur la même ligne. */
const FIELD_NO =
  /(:\s*(?:[Nn]on|NON|[Aa]ucune?|AUCUNE?|[Nn]éant|N[EÉ]ANT|[Ss]ans|SANS))(?:[^\S\n]*\n\s*|\s+(?=\p{Lu}\p{Ll}))/gu;
/** « Loué 450 € » ouvre une ligne ; en capitales ou en minuscules, elle peut poursuivre la précédente. */
const NEW_LINE = /^[-•*\s]*\p{Lu}\p{Ll}/u;

/** Phrases du texte ; dans une annonce en liste, une ligne courte et complète en est une. */
function splitLines(value: string): string[] {
  const lines = value
    .replace(FIELD_NO, "$1.\n")
    .split("\n")
    .map((line) => line.trim());
  return splitSentences(
    lines.reduce((text, line, index) => {
      const last = lines[index - 1] ?? "";
      const wrapped =
        last &&
        ((last.length > SHORT_LINE && !NEW_LINE.test(line)) ||
          UNFINISHED.test(normalizeText(last)));
      return `${text}${wrapped ? " " : "\n"}${line}`;
    }, ""),
  );
}

/** Une proposition sans aucun de ces mots ne dit rien d'un occupant ni, avec `FREE_TOPIC`, de l'occupation. */
const OCCUPANT_TOPIC =
  /occup|lou|loc|bail|loyer|habit|squat|resid|demeur|maint|\bvi(?!d)|expuls|liberation|sortie|quitter|presence|rented|lease|tenant/;
const FREE_TOPIC = /libre|free|vid|vacant/;

/** Où finit une clause générale : devant le premier constat, sinon à la fin. */
function generalClauseEnd(clause: string): number {
  for (const { index } of clause.matchAll(PRESENT_FACT)) {
    if (!SUPPOSED_FACT.test(clause.slice(Math.max(0, index - CONTEXT), index))) return index;
  }
  return clause.length;
}

/** La phrase sans ses clauses générales. */
function withoutGeneralClauses(sentence: string): string {
  let kept = "";
  let rest = sentence;
  for (let start = rest.search(GENERAL_CLAUSE); start >= 0; start = rest.search(GENERAL_CLAUSE)) {
    kept += `${rest.slice(0, start)}, `;
    const clause = rest.slice(start);
    rest = clause.slice(generalClauseEnd(clause));
  }
  return kept + rest;
}

/** La phrase sans le lot exclu de la vente ni ce qui en est dit. */
function withoutExcludedLot(sentence: string): string {
  const excluded = OUT_OF_SALE.exec(sentence);
  if (!excluded) return sentence;
  const after = sentence.slice(excluded.index + excluded[0].length);
  const next = after.search(OWN_SUBJECT);
  return sentence.slice(0, excluded.index) + (next < 0 ? "" : after.slice(next));
}

/** Propositions relues avant une annexe pour y trouver le logement énuméré avec elle. */
const LISTED = 8;

/** Propositions d'une phrase, sans les clauses qui ne décrivent pas le bien. */
function clausesOf(sentence: string): Clause[] {
  const question = sentence.endsWith("?");
  if (question && INTERROGATIVE.test(sentence)) return [];
  const conditional = CONDITIONAL_SENTENCE.test(sentence);
  const clauses = withoutGeneralClauses(
    withoutExcludedLot(conditional ? sentence.replace(CONDITIONAL_SENTENCE, "") : sentence),
  )
    .replace(/[\s.;!?]+$/, "")
    .replace(EITHER_WAY, "")
    .replace(TRAILING_DOUBT, " ")
    .split(CLAUSE_BREAK)
    .map((clause) => clause.trim())
    .filter(Boolean);
  // D'une question ou d'une hypothèse, seul un constat net est retenu, jamais « libre ».
  if (question || conditional)
    return clauses.filter((clause) => clause.search(PRESENT_FACT) >= 0).map(withoutFree);
  return clauses.map((clause, index) =>
    readClause(clause, () => clauses.slice(Math.max(0, index - LISTED), index).join(", ")),
  );
}

/** Vrai si un mot du motif constate un état : ni nié, ni supposé, ni passé, ni écarté par `accepts`. */
function states(
  clause: string,
  patterns: RegExp[],
  accepts: (before: string, after: string) => boolean = () => true,
): boolean {
  return patterns.some((pattern) => {
    for (const match of clause.matchAll(pattern)) {
      const end = match.index + match[0].length;
      const before = clause.slice(Math.max(0, match.index - CONTEXT), match.index);
      const after = clause.slice(end, end + CONTEXT);
      if (
        (NOT_DENIED.test(before) ||
          (PREVIOUS_FIELD.test(before) &&
            (FIELD_VALUE.test(after) || FIELD_NOUN.test(match[0])))) &&
        !DOUBT_BEFORE.some((doubt) => doubt.test(before)) &&
        !DOUBT_AFTER.some((doubt) => doubt.test(after)) &&
        !(VERB_DENIED_BEFORE.test(before) && VERB_DENIED_AFTER.test(after)) &&
        accepts(before, after)
      )
        return true;
    }
    return false;
  });
}

type Clause = {
  /** « libre » affirmé, au présent ou « vendu libre ». */
  free: boolean;
  /** « libre » est écrit, même promis, supposé ou limité au bail. */
  mentionsFree: boolean;
  /** « vendu libre » d'un bien qui « sera vendu » : un engagement, qu'une visite dément. */
  promised: boolean;
  notFree: boolean;
  /** « libre : non » : le bien n'est pas dit libre, sans qu'un occupant soit cité. */
  freeDenied: boolean;
  /** La proposition sans « libre de tout occupant », qui ne cite pas d'occupant. */
  rest: string;
};

const withoutFree = (clause: string): Clause => ({
  free: false,
  mentionsFree: false,
  promised: true,
  notFree: false,
  freeDenied: false,
  rest: clause,
});

/** « libre après… » d'un événement qui n'a pas encore eu lieu. */
function isAfterEventToCome(after: string): boolean {
  const event = FREE_AFTER.exec(after)?.[1];
  if (event === undefined || DONE.test(event)) return false;
  if (PLANNED.test(event)) return true;
  const year = /\ben\s+((?:19|20)\d\d)\b/.exec(event)?.[1];
  return !year || Number(year) >= new Date().getFullYear();
}

/** Vrai si « libre » ne parle que d'une annexe, et non du logement énuméré avec elle. */
function isAnnexOnly(before: string, previous: () => string): boolean {
  if (!ACCESSORY.test(before) || HAS_DWELLING.test(before)) return false;
  if (ANNEX_SUBJECT.test(before)) return true;
  const listed = previous();
  return !HAS_DWELLING.test(listed) || STATED.test(listed);
}

/** Lit une proposition ; `previous` : celles qui la précèdent dans la phrase. */
function readClause(clause: string, previous: () => string): Clause {
  if (!OCCUPANT_TOPIC.test(clause) && !FREE_TOPIC.test(clause)) return withoutFree(clause);
  let freeDenied = false;
  let free = false;
  let mentionsFree = false;
  let promised = true;
  let notFree = false;
  let rest = clause;
  for (const pattern of NOT_FREE_PATTERNS) {
    for (const { index } of rest.matchAll(pattern)) {
      if (!SUPPOSED_BEFORE.test(rest.slice(Math.max(0, index - CONTEXT), index))) notFree = true;
    }
    rest = rest.replace(pattern, "#");
  }
  for (const pattern of FREE_PATTERNS) {
    for (const match of rest.matchAll(pattern)) {
      mentionsFree = true;
      const end = match.index + match[0].length;
      const before = rest.slice(Math.max(0, match.index - CONTEXT), match.index);
      const after = rest.slice(end, end + CONTEXT);
      if (FREE_DENIED.test(after)) {
        freeDenied = true;
        continue;
      }
      if (pattern === FREE_PATTERNS[0] && !FREE_OF_OCCUPATION.test(match[0])) continue;
      if (
        NOT_DENIED.test(before) &&
        !DENIED_FAR.test(before) &&
        !NOT_ESTABLISHED.test(before) &&
        !(TO_COME.test(before) && !match[0].startsWith("vendu")) &&
        !NEIGHBOUR_BEFORE.test(before) &&
        !isAnnexOnly(before, previous) &&
        !FREE_LATER.test(after) &&
        !isAfterEventToCome(after)
      ) {
        free = true;
        if (FREE_EXCEPT.test(after)) notFree = true;
        if (!/\bser(?:a|ont)\s+vendue?s?\b/.test(before + match[0])) promised = false;
      }
    }
    rest = rest.replace(pattern, "#");
  }
  return { free, mentionsFree, promised, notFree, freeDenied, rest };
}

// --- De quoi parle la phrase ---

const HAS_DWELLING = new RegExp(
  String.raw`\b(?:${PREMISES}|[tf]\s?[1-9]|(?:du|tri)plex|\d+\s+pieces|bureaux?|commerces?)\b`,
);
/** « le parking est libre » : l'annexe est le sujet ; « appartement, cave et garage libres » l'énumère. */
const ANNEX_SUBJECT = new RegExp(
  String.raw`\b(?:seule?s?|(?:le|la|l|son|sa)\s+(?:\S+\s+){0,2}?(?:${ANNEX_OR_EQUIPMENT})\s.*\best)\b`,
);
const STATED = /\b(?:louee?s?|occupee?s?)\b/;
/** Le dernier bien nommé qui n'est pas un complément (« de l'immeuble », « des lots », « dont deux lots »). */
const SUBJECT = new RegExp(
  String.raw`(?<!\b(?:de|du|des|d|dans|dont|au|aux)\s(?:[^\s,]+\s)?)\b(${PREMISES}|il|elle|ils|elles)\b`,
  "g",
);
/** Une part de la copropriété, un bien voisin ou comparable : pas le bien vendu. */
const OTHER_PROPERTY =
  /%|\bpour\s+moitie|\bmajoritairement|\bprincipalement|\ben\s+partie|\bvoisin|\bmitoyen|\bsimilaire|\bcomparable|\bau\s+dessus|\bdu\s+dessus|\bdu\s+dessous|\ben\s+face|\bgardien/;
/** « libre au 1er mars, actuellement loué » : le même bien, « # » tenant la place de « libre ». */
const SAME_AS_FREE = /#[^,]*,\s+(?:actuellement|encore|toujours)\s+$/;
/** Un second sujet entre le bien et le mot : « appartement libre, la cave louée ». */
const NEW_SUBJECT = /(?:^|[\s,])(?<!\b(?:de|a|par|sur|dans)\s)(?:le|la|les|l|une?|des)\s/;
/** Rubrique d'un tableau qui parle du bien : « Occupation : occupé », « Lot 1 : loué ». */
const OWN_LABEL = /(?:^|\s)(?:occupation|situation|etat|statut|lot|disponibilite)\b[^:]*:\s*$/;
/** « lot 3 », « lot n° 3 », « lot numéro 3 ». */
const LOT_NUMBER = String.raw`\blot\s+(?:n(?:umero)?\s*°?\s*)?\d+`;
const NUMBERED_LOT = new RegExp(LOT_NUMBER);

const isOtherProperty = (before: string, after: string): boolean =>
  OTHER_PROPERTY.test(before) || OTHER_PROPERTY.test(after.slice(0, 40));

/**
 * Vrai si « loué » ou « occupé », précédé de `before`, parle du bien que le texte dit libre. Un lot numéroté
 * ou un bien énuméré avec lui (`listed`) en est toujours ; ailleurs, le local commercial, l'immeuble et
 * les biens au pluriel n'en sont que s'ils sont ce que le texte dit libre (`freeText`).
 */
function isAboutSale(before: string, after: string, listed: boolean, freeText: string): boolean {
  if (isOtherProperty(before, after)) return false;
  if (!before.trim() || OWN_LABEL.test(before) || SAME_AS_FREE.test(before)) return true;
  if (ACCESSORY.test(before) && LET_WITH_IT.test(after)) return true;
  const subject = [...before.matchAll(SUBJECT)].at(-1);
  if (!subject) return false;
  const between = before.slice(subject.index + subject[0].length);
  if (NEW_SUBJECT.test(between) || ACCESSORY.test(between)) return false;
  if (listed || NUMBERED_LOT.test(before)) return true;
  return (
    !/^(?:local|locaux|immeubles?|(?!lieux|ils|elles)\w+s)$/.test(subject[1]) ||
    new RegExp(String.raw`\b${subject[1]}\b`).test(freeText)
  );
}

// --- Le commerce vendu avec le bien libre ---
// L'énumération dans une même phrase se lit comme `_is_shop_listed_with_free_dwelling` de
// `services/data-pipeline/src/occupancy_statements.py` ; d'une phrase à l'autre, seul le site lit.

/** « commerce de 80 m² loué », « boutique au rez-de-chaussée, louée » ; « un commerce occupe l'angle » ne dit rien. */
const SHOP_IN_USE = globalPattern(
  String.raw`(?<!\bancien(?:ne)?s?\s)\b(?:commerces?|boutiques?|magasins?|local\s+commercial|locaux\s+commerciaux)` +
    String.raw`(?:\s+(?:au|en|du)\s+(?:rez[\s-]de[\s-]chaussee|rdc)|\s+(?:de|d\s+environ)\s+\d[\d.,]*\s*m\S*)*[\s,(]+` +
    String.raw`(?:(?:est|sont|(?<reported>serai(?:t|ent)))\s+)?${NOW}?(?:(?<rented>louee?s?|exploitee?s?\s+par\s+(?:une?|le|la|des)\s+locataires?)|occupee?s?)\b` +
    String.raw`(?!\s+(?:les?|la|l|une?)\s|\s*[,(]\s*(?:lot\s+)?(?:non\s+(?:comprise?s?|vendue?s?)|hors\s+vente)\b|\s+par\s+(?:des|du)\s+(?:gravats|meubles|encombrants|mobilier|materiel)|` +
    String.raw`(?:(?!\bet\b)[^,;]){0,60}?\b(?:precedemment|auparavant|autrefois|jadis|a\s+proximite|dans\s+la\s+rue|hors\s+vente|(?:pas|non)\s+comprise?s?\s+(?:dans|a)|partie\s+de\s+la\s+vente)\b)`,
);
const FREE_STATE = String.raw`(?:(?!\btout\b)[^;]){0,60}?\b(?:libre|vide|vacante?|inoccupee?)s?\b`;
/**
 * Après le commerce, un lien d'énumération : « et … », « , un … », « , au premier étage un … ». « Immeuble avec commerce
 * occupé, appartement libre » ne fait que situer le bien.
 */
const FREE_DWELLING_AFTER = new RegExp(
  String.raw`^(?:(?!\btout\b)[^;])*?(?:\bet\s+(?:(?!\btout\b)[^;,])*?|,\s+(?:aux?\s[^,;]{0,25}?\s)?(?:d\s+)?(?:une?|deux|trois|quatre|\d+)\s+)${DWELLING}\b${FREE_STATE}`,
);
const FREE_DWELLING_BEFORE = new RegExp(
  String.raw`\b${DWELLING}\b${FREE_STATE}(?:(?!\b(?:proches?|proximite|pres|dans|avec|sur|dessus|face)\b)[^,;]){0,60}?\b(?:et|ainsi\s+que?)\s+(?:(?:de|d)\s+)?(?:(?:une?|le|la|les|des|deux|trois|\d+)\s+)?$`,
);
/** « à deux pas d'un », « au-dessus de la », « environnement : » : un commerce des alentours. */
const AROUND =
  /\b(?:proches?|proximite|pres|pas|face|cote|dessus|dessous|jouxt\w+|surplomb\w+|environnement)(?:\s+(?:immediate|de|du|des|d|les?|la|une?|deux|plusieurs|nombreux))*[\s:]*$/;
/** « dans un immeuble avec un », « la copropriété comprend un ». */
const IN_SHARED_BUILDING =
  /\b(?:copropriete|residence|quartier|secteur|(?:dans|depend\w*\s+d)\s+(?:une?|le|la|l)\s+(?:\S+\s+)?(?:immeuble|batiment))\b[^,;:]*\b(?:avec|dont|offr\w+|compren\w+|compos\w+|compt\w+|abrit\w+)\b[^,;:]*$/;
/** « les logements sont vacants », « immeuble libre ». */
const SEVERAL_FREE = new RegExp(
  String.raw`\b(?:(?:logement|appartement|studio)s|(?<!\b(?:dans\s+(?:une?|le|la|l)|de\s+l)\s)immeubles?)\s(?:[^,;:]{0,40}?\s)?(?:libre|vide|vacante?|inoccupee?)s?\b`,
);
const LOT_LABEL = new RegExp(String.raw`${LOT_NUMBER}\s*:\s*(?:(?:une?|le|la)\s+)?$`);

/**
 * L'état du commerce loué ou occupé de la phrase, s'il est vendu avec le bien que `freeText` dit libre : énuméré avec
 * un logement libre, lot numéroté, ou vendu avec plusieurs logements ou l'immeuble entier.
 */
function soldShopInUse(
  sentence: string,
  freeText: string,
): "rented" | "occupied" | "reported" | null {
  for (const match of sentence.matchAll(SHOP_IN_USE)) {
    const end = match.index + match[0].length;
    const before = sentence.slice(Math.max(0, match.index - 2 * CONTEXT), match.index);
    const after = sentence.slice(end, end + 2 * CONTEXT);
    const listed = FREE_DWELLING_AFTER.test(after) || FREE_DWELLING_BEFORE.test(before);
    const soldTogether =
      LOT_LABEL.test(before) ||
      (!AROUND.test(before) &&
        !IN_SHARED_BUILDING.test(before) &&
        !/\bd[eu]s?\s+$/.test(before) &&
        SEVERAL_FREE.test(freeText));
    if (!listed && !soldTogether) continue;
    if (match.groups?.reported) return "reported";
    return match.groups?.rented ? "rented" : "occupied";
  }
  return null;
}

/** Vrai si l'occupant n'est cité que par une règle (« l'occupant qui se maintient peut être expulsé »). */
const isRule = (before: string, after: string): boolean =>
  RULE_VERB.test(after) && (RULE_SUBJECT.test(before) || /^\s+qui\b/.test(after));

/** Un mot d'occupation, compris ou non par la lecture. */
const MENTION = new RegExp(
  [
    String.raw`\boccupee?s?\b${NOT_ROOMS}`,
    String.raw`\b(?:louee?|habitee?|squattee?)s?\b`,
    String.raw`\blocataires?\s+(?:(?:est|sont)\s+)?${NOW}*en\s+place\b`,
    String.raw`\by\s+(?:reside|demeure|habite|vi(?:t|vent)|maintien(?:t|nent))(?:nt)?\b`,
    String.raw`\boccup(?:ent|er)\s+${NOW}*les\s+lieux\b`,
    String.raw`\b(?:vit|vivent|vivre)\s+${NOW}*dans\b`,
    // Le point de « OCC. PAR » finit une phrase au découpage.
    String.raw`\bocc(?:\.|\s+par\b)`,
    String.raw`\bdonnee?s?\s+en\s+location\b`,
    String.raw`\blocations?\s+en\s+cours\b`,
    String.raw`\b${LEASE}\s+(?:(?:a|ont)\s+ete\s+)?consentis?\b`,
    String.raw`\bresidence\s+principale\s+(?:du|de\s+la|des)\s+(?:debit|saisi|partie\s+saisie|propriet)`,
  ].join("|"),
  "g",
);
/** « n'est ni loué ni occupé », « non loué » : la source et le texte disent la même chose. */
const PLAINLY_DENIED =
  /\b(?:ne|n)\s+(?:est|sont)\s+(?:(?:pas|ni)\s+(?:(?:actuellement|encore|louee?s?|occupee?s?|habitee?s?|ni|ou)\s+)*)$|(?<!:\s*)\bnon\s+$|\b(?:aucun|pas\s+de)\s+$/;
/** Une négation bornée (« pas occupé par son propriétaire », « pas loué meublé ») laisse place à un occupant. */
const UNBOUNDED = /^\s*(?:$|[.,;!)]|(?:ni|ou|et|a\s+ce\s+jour|actuellement|depuis)\b)/;
/** « rien n'indique que le bien n'est pas occupé », « nul ne sait si… » : un doute. */
const UNSURE =
  /\b(?:que?|qu\s+ils?|ignor\w+|sa(?:it|is|vent|voir|vons)|di(?:t|re|sent)|determin\w+|precis\w+|verifi\w+|demand\w+|confirm\w+|etabli\w*|indiqu\w+)\b/;
/** « si l'immeuble est loué, … » : l'hypothèse porte sur le mot, dans sa propre proposition. */
const HYPOTHESIS = new RegExp(
  String.raw`\b(?:si|s\s+ils?|lorsqu\w*|(?:en|au|le)\s+${IN_CASE}|tant\s+qu\w*)\b[^,:]*$`,
);
/** Une occupation dite finie : « le locataire a quitté les lieux », « n'est plus occupé ». */
const ENDED =
  /\b(?:(?:a|ont|ayant)\s+(?:quitte|libere|restitue|rendu)|(?:est|sont)\s+partie?s?|(?:ne|n)\s+(?:est|sont)\s+plus|ancien(?:ne)?s?|anciennement|precedemment|autrefois|jadis|par\s+le\s+passe)\b/;
/** Une autre part de l'immeuble ou ses alentours : « le local du rez-de-chaussée », « résidence habitée ». */
const ELSEWHERE =
  /\bdu\s+(?:rez\s+de\s+chaussee|rez-de-chaussee|rdc)\b|\b(?:residence|copropriete|quartier|secteur|zone)\s+$/;

/** « … si la copropriété l'autorise Loué 600 € », « occupé par le débiteur » : le constat se lit sans son sujet. */
const isDetailed = (mention: string): boolean => mention.search(PRESENT_FACT) === 0;

/**
 * Filet de sécurité : vrai si la phrase écrit un mot d'occupation du bien que la lecture n'a pas retenu. Quand le
 * texte ne dit pas lui-même le bien libre, ce mot suffit à ne pas afficher « Libre » sur la foi de la source.
 * Une clause générale, une hypothèse ou une négation nette ne disent rien d'un occupant.
 */
function mentionsOccupation(sentence: string): boolean {
  if (ENDED.test(sentence)) return false;
  const described = withoutGeneralClauses(sentence);
  for (const match of described.matchAll(MENTION)) {
    const end = match.index + match[0].length;
    const before = described.slice(Math.max(0, match.index - CONTEXT), match.index);
    const after = described.slice(end, end + CONTEXT);
    const explained =
      !UNSURE.test(before) &&
      ((HYPOTHESIS.test(before) && !isDetailed(described.slice(match.index, end + CONTEXT))) ||
        (PLAINLY_DENIED.test(before) && UNBOUNDED.test(after)));
    if (
      !explained &&
      !OTHER_PROPERTY.test(before) &&
      !ELSEWHERE.test(before) &&
      !isOver(before, after)
    )
      return true;
  }
  return false;
}

/**
 * Pour chaque phrase, la proposition à partir de laquelle « loué » parle d'un bail fini : la première si c'est le même
 * bail, dans la phrase ou dans une phrase suivante (« Bail au profit d'un tiers. Ce bail a été résilié. »).
 */
function rentalEnds(
  sentences: { sentence: string; current: string; ended: EndedLease | null; clauses: Clause[] }[],
): number[] {
  const endedLater: EndedLease[] = [];
  return [...sentences]
    .reverse()
    .map(({ sentence, current, ended, clauses }) => {
      const over = endedLater.some((lease) => isLeaseOf(lease, sentence, lease.before));
      if (ended) endedLater.push(ended);
      if (over) return 0;
      if (!ended || (LET_AFTER_THE_END.test(current) && !OTHER_PREMISES.test(ended.name)))
        return clauses.length;
      const end = Math.max(
        clauses.findIndex(({ rest }) => rest.includes(ENDED_MARK)),
        0,
      );
      const rental = clauses.slice(0, end).map(({ rest }) => rest);
      return isLeaseOf(ended, rental.join(", "), ended.clause) ? 0 : end;
    })
    .reverse();
}

const leavesTheProperty = (before: string, after: string): boolean =>
  !UNSURE.test(before) && !NOT_THIS_PRESENCE.test(after);

const isPresence = (before: string, after: string): boolean =>
  !NOT_OCCUPANT.test(before) && !NOT_THIS_PRESENCE.test(after) && !isRule(before, after);

/** Lit un texte phrase par phrase, puis proposition par proposition. */
export function readOccupancy(value: string): OccupancyReading {
  const text = normalizeText(value);
  const leaseDoubt = LEASE_DOUBT.test(text);
  // « ; » sépare deux propositions d'une même énumération (« Le studio est vacant ; l'autre est loué »).
  let list = 0;
  const accessoryRental = MAIN_PREMISES_NAMED.test(text) ? ACCESSORY_RENTAL : EQUIPMENT_RENTAL;
  const sentences = splitLines(value).map((raw) => {
    const sentence = restated(normalizeStatement(raw))
      .replace(NEIGHBOUR_RENTAL, " ")
      .replace(accessoryRental, " ")
      // Sa fin n'est pas celle d'un autre bail.
      .replace(NO_LEASE_YET_OR_ANY_MORE, " precedent ");
    const { current, ended } = withoutEndedLeases(sentence);
    const read = {
      list,
      doubt: SENTENCE_DOUBT.test(sentence),
      sentence,
      current,
      ended,
      clauses: clausesOf(current),
      freeText: "",
      mentioned: mentionsOccupation(sentence),
    };
    if (read.clauses.some((clause) => clause.mentionsFree)) read.freeText = sentence;
    if (!sentence.endsWith(";")) list += 1;
    return read;
  });
  const freeClauses = sentences.flatMap(({ clauses }) => clauses.filter(({ free }) => free));
  const isFree = freeClauses.length > 0;
  // « Vendu libre après expulsion des occupants » : dès que le texte parle d'un bien libre, un mot isolé
  // ne suffit plus, la phrase doit parler du bien.
  const strict = sentences.some((sentence) => sentence.freeText);
  const promised = freeClauses.every((clause) => clause.promised);
  const freeText = sentences.map((sentence) => sentence.freeText).join(" ");
  const freeLists = new Set(sentences.filter((s) => s.freeText).map((s) => s.list));

  const rentedPatterns = strict ? RENTED_CONTRADICTIONS : RENTED_PATTERNS;
  const readsHolder = !strict && !HOLDER_LEAVING.test(text);
  let rented = LEASE_ONLY.test(text);
  let wasRented = false;
  let leaseSignal = rented;
  let occupied = false;
  let withoutLease = false;
  let evictionSignal = false;
  let reported = !isFree && sentences.some(({ mentioned }) => mentioned);
  const rentalEnd = rentalEnds(sentences);
  const lastDeparture = sentences
    .map(({ clauses }) => clauses.some(({ rest }) => states(rest, HOLDER_LEFT, leavesTheProperty)))
    .lastIndexOf(true);
  for (const [position, { list, doubt, clauses }] of sentences.entries()) {
    clauses.forEach(({ notFree, freeDenied, rest }, index) => {
      if (freeDenied) reported = true;
      if (!OCCUPANT_TOPIC.test(rest) && !notFree) return;
      // Le sujet peut être dans la proposition qui précède : « l'appartement, situé au 2e, loué ».
      const previous = index ? `${clauses[index - 1].rest.slice(-CONTEXT)}, ` : "";
      const constates = (before: string, after: string) => {
        if (
          strict &&
          !(
            (promised || !WAS.test(before)) &&
            isAboutSale(previous + before, after, freeLists.has(list), freeText)
          )
        )
          return false;
        if (isOver(before, after)) return false;
        if (isRule(before, after)) return false;
        if (!REPORTED_BEFORE.test(before)) return true;
        if (PROJECT_BEFORE.test(previous + before)) return false;
        reported = true;
        return false;
      };

      const ofTheProperty = (before: string, after: string) =>
        !OTHER_PREMISES.test(before) && !OTHER_PREMISES.test(after);
      const rental =
        states(rest, rentedPatterns, constates) ||
        (index < rentalEnd[position] &&
          position >= lastDeparture &&
          states(rest, NEW_LEASES, ofTheProperty)) ||
        (readsHolder &&
          states(
            rest,
            LEASE_HOLDER,
            (before, after) => ofTheProperty(before, after) && constates(before, after),
          ));
      const leased = rental && index < rentalEnd[position];
      if (rental && !leased) reported = true;
      if (leased) leaseSignal = true;
      // Un doute retient « Loué », pas un occupant déclaré : « se déclarant occupante ; bail non
      // produit » reste un indice « occupé ».
      if (leased && (doubt || leaseDoubt)) reported = true;
      else if (leased) {
        if (WAS.test(rest)) wasRented = true;
        else rented = true;
      }

      if (
        notFree ||
        states(rest, PRESENCE_PATTERNS, (before, after) => isPresence(previous + before, after)) ||
        states(rest, strict ? OCCUPIED_CONTRADICTIONS : OCCUPIED_PATTERNS, constates)
      ) {
        occupied = true;
        if (OCCUPIED_WITHOUT_LEASE.test(rest)) withoutLease = true;
      }
      if (!evictionSignal) evictionSignal = states(rest, EVICTION_PATTERNS);
    });
  }

  const soldShops = isFree
    ? sentences.map(({ sentence }) => soldShopInUse(sentence, freeText))
    : [];
  if (soldShops.includes("rented")) rented = leaseSignal = true;
  if (soldShops.includes("occupied")) occupied = true;
  if (soldShops.includes("reported")) reported = true;

  // « Était loué ; désormais occupé sans droit ni titre » : l'état présent l'emporte.
  if (wasRented && !occupied) rented = true;

  const statuses: OccupancyReading["statuses"] = [];
  if (isFree) statuses.push("free");
  if (rented) statuses.push("rented");
  // « occupé par un locataire » est un seul constat ; un occupant sans bail en est un second.
  if (occupied && (!rented || withoutLease)) statuses.push("occupied");
  if (!statuses.length && (reported || leaseDoubt || sentences.some(({ doubt }) => doubt)))
    statuses.push("to_confirm");
  return { statuses, leaseSignal, evictionSignal, reported, withoutLease };
}

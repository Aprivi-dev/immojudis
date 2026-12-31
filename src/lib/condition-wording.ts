/** Le vocabulaire de l'état d'un bien, commun à l'analyse des travaux et au scénario suggéré. */
import { normalizeText } from "@/lib/analysis-text";

// Expressions lues sur un texte passé par `conditionText`.
export const FULLY = "(?:entierement|totalement|completement|integralement)";
export const FULL = "(?:complete|totale|entiere|integrale|generale)";
export const RENOVATED = "(?:renove|rehabilite|rafraichi|modernise|restaure|refait|repeint)e?s?";
export const RENOVATION =
  "(?:renovations?|rehabilitation|rafraichissement|refection|remise en etat)";
export const CARRIED_OUT = "(?:realise|effectue|termine|acheve|fait(?! l objet))e?s?";
export const GOOD_STATE =
  "(?:tres )?(?:bon|excellent|parfait) etat(?: (?:general|d entretien|d usage))*";
export const BAD_STATE = "(?:tres )?mauvais etat(?: (?:general|d entretien))*";
/** Avec cet adjectif, « pas de gros travaux » en laisse d'autres. */
export const WORKS_SIZE = "(?:gros|petits|importants|lourds|grands)";
export const NO_WORKS = `(?:sans|aucune?s?|pas d(?:e|)) (?:(?:${WORKS_SIZE} )?travaux(?: d(?:e|) (?:${RENOVATION}|entretien))?|${RENOVATION})`;
export const NOT_DAMAGED = "(?:non|pas) (?:degrade|vetuste|insalubre|sinistre)e?s?";

/** Une pièce, un équipement, une annexe, les abords, une obligation : leur bon état n'est pas celui du bien. */
export const ELSEWHERE =
  "(?:peintures?|papiers? peints?|revetements?|(?<!sous-)sols?|parquets?|carrelages?|faiences?|receveur|flocages?|materiaux|murs?|plafonds?|volets?|portes?|portails?|clotures?|fenetres?|vitrages?|menuiseries|placards?|meubles?|mobilier|compteurs?|chaudiere|radiateurs?|equipements?|cuisine|salles?|sejour|chambre|sanitaires|wc|toiture|charpente|couverture|facades?|ravalement|electricite|installations?|plomberie|chauffage|isolation|communs|parties communes|copropriete|syndic|hall|escaliers?|ascenseur|dependances?|garage|cave|grange|annexe|veranda|piscine|exterieur|(?<!(?:le|du|un) )quartier|secteur|ecole|proximite|dans une?(?! (?:tres )?(?:bon|excellent|parfait) etat)|(?:dans|sein|d) (?:un |une |l |cet |cette )?(?:[a-z]+ )?(?:immeuble|residence|batiment)|aucune piece|rien n|seule?|ne peut|etait|adjudicataire|acquereur|locataire|preneur|bail|devra|engage|tenir|maintenir|entretenir|remettre|remise|rendre|restitu\\w+)";

const every = (source: string) => new RegExp(`\\b(?:${source})\\b`, "g");

const DENIAL = "(?:sans|ni|non|pas|absence|loin|aucune?s?)";
/** Les mots entre la négation et ce qu'elle nie : « pas EN bon état », « pas FRAPPÉ D'UN arrêté ». */
const LINK = `(?:en|dans|ete|etre|encore|vraiment|${FULLY}|(?:considere|declare|juge|classe|frappe|vise|touche|concerne|constate|releve)e?s?|comme|subi|fait l objet|objet|traces?|signes?|presence|de|du|des|d|une?|la|le|les|l)`;
const LINKED_DENIAL = every(`(${DENIAL})(?: ${LINK})* ${LINK}(?= )`);
const DENIED_CHOICE = every(`(${DENIAL}(?: [a-z-]+){1,5}) ou(?= )`);

/**
 * Le texte normalisé, chaque négation ramenée contre le mot qu'elle nie, là où `affirmed` la cherche :
 * « n'a jamais été rénové » se lit « n a pas renove », « ni vétuste ou dégradé » « ni vetuste ni degrade ».
 * « Vétusté », le mot des clauses de vente et des baux, devient « vetustete » : sans accent, il se
 * confondrait avec « vétuste ».
 */
export function conditionText(value: string): string {
  return normalizeText(value.normalize("NFC").replace(/(v[ée]tust)é/gi, "$1ete"))
    .replaceAll("œ", "oe")
    .replace(/\bjamais\b/g, "pas")
    .replace(/\b(n (?:est|sont|a|ont)) plus\b/g, "$1 pas")
    .replace(LINKED_DENIAL, (match, denial: string) =>
      // « Pas de travaux » garde sa forme : `NO_WORKS` la lit.
      / d(?:e|)$/.test(match) && match.split(" ").length === 2 ? match : denial,
    )
    .replace(DENIED_CHOICE, "$1 ni");
}

/** Une rénovation plus ancienne ne dit plus l'état d'aujourd'hui. */
const RECENT_YEARS = 10;

export function isRecentRenovation(year: string): boolean {
  const age = new Date().getFullYear() - Number(year);
  return age >= 0 && age <= RECENT_YEARS;
}

/** Ce qui ne demande pas de travaux : travaux écartés, bon état, travaux déjà faits. */
const NOT_NEEDED = [
  `${NO_WORKS}(?: (?:importante?s?|lourde?s?))*`,
  // « Travaux à prévoir : aucun. »
  `(?:travaux|${RENOVATION})(?: [a-z]+){0,3} ?: ?(?:aucune?s?|neant|non)(?= ?(?:[,.;]|$))`,
  `${NOT_DAMAGED}|pas a (?:renover|rehabiliter|rafraichir|moderniser)`,
  GOOD_STATE,
  `peintures? (?:${RENOVATED}|neuves?|recentes?)`,
  // « Une rénovation a été effectuée en 2015 », mais pas « rénovation à prévoir » ni « non réalisée ».
  `(?:${RENOVATION}|(?:gros |petits )?travaux|desamiantage)(?: (?!(?:a|doit|devra|sera|etre|non|pas|reste|prevue?s?)\\b)[a-z]+){0,5}(?: (?:a|ont) ete)? ${CARRIED_OUT}`,
  `(?:ayant|a) fait l objet d une ${RENOVATION}`,
  `${RENOVATION}(?: ${FULL})? (?:soignee?|recente?|de qualite|en (?:19|20)\\d\\d)`,
].map(every);

/** « Rénové », avec ce qui le précède : « non rénové » et « devrait être rénové » laissent les travaux à faire. */
const RENOVATED_WITH_LEAD = every(
  `(?:([a-z]+ (?:d )?)?\\b(etre) |(non|pas) )?(?:(?:${FULLY}|recemment|encore|ete) ){0,3}${RENOVATED}`,
);
/** « Semble être rénové », « vient d'être rénové ». */
const NOT_TO_DO_LEAD = /^(?:sembl|parai|vien|venant|pas)/;

/** Le texte sans ce qui ne demande pas de travaux. */
export function worksLeft(text: string): string {
  const left = NOT_NEEDED.reduce((rest, formula) => rest.replace(formula, " "), text);
  return left
    .replace(RENOVATED_WITH_LEAD, (match, before?: string, toBe?: string, not?: string) =>
      not || (toBe && !NOT_TO_DO_LEAD.test(before ?? "")) ? match : " ",
    )
    .replace(/\s+/g, " ");
}

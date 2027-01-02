import { ANSWER_MARKER_RE } from "@/lib/information-agent-inbound/answer-marker";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";

/**
 * Mentions types ajoutées en pied d'un courriel professionnel : confidentialité (« Ce message est confidentiel… »,
 * « Toute diffusion non autorisée est interdite. ») et protection des données (« Conformément au RGPD, vous disposez
 * d'un droit d'accès, d'opposition… »). Leurs mots (« opposition », « CNIL », « RGPD ») ne sont pas une plainte.
 *
 * Module pur, lu par les seuls détecteurs d'opposition (`reply-intent.ts`). Une phrase n'est retirée que si elle est
 * une mention type d'un bout à l'autre, après la formule de politesse ou la signature, sans aucune demande, aucun
 * ordre ni marque de l'auteur (`WRITTEN_BY_THE_AUTHOR_RE`). Une réponse dont une mention a ainsi été mise de côté se
 * lit, mais rien n'en est publié sans relecture (`reception-review.ts`).
 */

const u = unicodeWordBoundaries;

/** Ligne qui ouvre la fin du message : formule de politesse ou « -- ». */
export const CLOSING_LINE_RE =
  /^[ \t>]*(?:--[ \t]*$|(?:(?:bien|tr[èe]s|sinc[èe]rement|votre\s+bien)\s+)?(?:cordialement|cdlt|confraternellement|d[ée]vou[ée]e?s?|respectueusement|sinc[èe]rement)(?![\p{L}\p{N}])|bien\s+[àa]\s+vous(?![\p{L}\p{N}])|sentiments\s+d[ée]vou[ée]s|(?:sinc[èe]res\s+|meilleures\s+)?salutations(?![\p{L}\p{N}])|(?:(?:je\s+vous\s+prie|nous\s+vous\s+prions)\s+(?:de\s+|d['’])|veuillez\s+)(?:agr[ée]er|croire|recevoir)(?=[^.!?]{0,120}(?:salutations|sentiments|consid[ée]ration|d[ée]vouement)))/imu;

const MESSAGE = String.raw`(?:message|courriel|courrier\s+[ée]lectronique|e-?mail|mail|envoi|transmission)`;
/** Référence à un texte qui ouvre souvent la mention : « Conformément à la loi Informatique et Libertés, … ». */
const LAW_OPENING = String.raw`(?:(?:conform[ée]ment|en\s+application|en\s+vertu|dans\s+le\s+cadre)\b[^.!?:]{0,160}?,\s*)?`;
const PERSONAL_DATA = String.raw`(?:donn[ée]es|informations)\b.{0,80}?\b(?:personnel(?:le)?s?|collect[ée]e?s|recueillies?)`;
/** Chaque mention type commence la phrase : un texte qui la précède est écrit par l'auteur. */
const NOTICE_RES = [
  // « Ce message (et ses pièces jointes) est confidentiel / destiné à… / couvert par le secret professionnel ».
  String.raw`(?:ce|cet|le\s+pr[ée]sent|this)\s+${MESSAGE}\b.{0,160}?\b(?:confidenti\p{L}*|secret\s+professionnel|destin[ée]e?s?|destinataires?|intention\s+exclusive|usage\s+exclusif|privileged|intended)\b`,
  // « Toute utilisation ou diffusion non autorisée (de ce message) est interdite. »
  String.raw`toute\s+(?:utilisation|diffusion|divulgation|publication|reproduction|copie|modification|distribution|exploitation)\b.*\bnon\s+(?:autoris|express[ée]ment)\p{L}*.{0,160}?\b(?:interdite?s?|prohib[ée]e?s?)\b`,
  // « Conformément au RGPD, vous disposez d'un droit… », « vos données personnelles sont traitées… ».
  String.raw`${LAW_OPENING}vous\s+(?:disposez|b[ée]n[ée]ficiez|pouvez\s+(?:[ée]galement\s+|aussi\s+)?(?:exercer|vous\s+opposer|introduire|saisir))\b.{0,240}?\b(?:droits?|r[ée]clamation|cnil|traitement)\b`,
  String.raw`${LAW_OPENING}(?:vos|les)\s+${PERSONAL_DATA}\b.{0,160}?\b(?:trait[ée]e?s?|traitement|conserv[ée]e?s)\b`,
  // « Notre cabinet traite vos données personnelles pour la gestion des dossiers. »
  String.raw`(?:notre|le|la|l['’])\s*(?:cabinet|[ée]tude|soci[ée]t[ée]|office|structure|selarl|scp)\b.{0,80}?\b(?:traite|collecte|recueille|conserve)\s+(?:vos|des|les)\s+${PERSONAL_DATA}\b`,
  String.raw`pour\s+(?:exercer\s+(?:vos|ces)\s+droits|en\s+savoir\s+plus\s+sur\s+(?:la\s+protection|le\s+traitement|vos\s+droits))\b`,
  String.raw`(?:notre\s+)?politique\s+de\s+(?:confidentialit[ée]|protection\s+des\s+donn[ée]es)\b`,
].map((source) => u(new RegExp(String.raw`^[^\p{L}\p{N}]*${source}`, "iu")));

/** Demande, ordre, première personne, opposition, ou propos sur la fiche : jamais une mention type. */
const WRITTEN_BY_THE_AUTHOR_RE = u(
  /\b(?:merci|veuillez|pri(?:e|ons|[èe]re)|demand\p{L}*|exig\p{L}*|souhait\p{L}*|refus\p{L}*|je|me|moi|nous|mon|ma|mes|stop|fiche|site|immojudis|annonces?|sans\s+(?:mon|notre|son|l['’])\s*accord|ne\s+(?:pas|plus|doi\p{L}*|peu\p{L}*|saurai\p{L}*|devr\p{L}*)|(?:n['’]|ne\s)[^.!?]{0,40}\b(?:pas|plus|aucun\p{L}*|rien|jamais))\b|\b[jm]['’]|\b(?:supprim|effac|retir|cess|arr[êe]t|diffus|communiqu|partag|transmet(?:t|s\b)|publi)(?:e|es|ez|er|ons|ent|[ée]e?s?|r?a|ons)?\b|\boppos(?:e|ent|ons|ition)\b/iu,
);
/** « droit d'accès, de rectification et d'opposition », « vous opposer » : le droit rappelé, pas exercé. */
const RIGHT_OF_OBJECTION_RE = u(
  /\bdroits?\b[^.!?]{0,200}?\bd['’]opposition\b|\bvous\s+opposer\b/giu,
);

function isNotice(sentence: string): boolean {
  return (
    NOTICE_RES.some((pattern) => pattern.test(sentence)) &&
    !WRITTEN_BY_THE_AUTHOR_RE.test(sentence.replace(RIGHT_OF_OBJECTION_RE, " "))
  );
}

/** Phrases d'un texte recoupé à 72 colonnes : une ligne qui commence en minuscule continue la précédente. */
const SENTENCE_BREAK_RE = /((?<=[.!?])\s+|\n\s*\n|\n(?=[\s>]*[^\s>\p{Ll}]))/u;

/** Texte sans les mentions types qui suivent la formule de politesse ou la signature. */
export function withoutLegalNotice(text: string): string {
  const start = CLOSING_LINE_RE.exec(text)?.index;
  if (start === undefined) return text;
  // Ce qui a été écrit dans notre message cité, ajouté après la signature, est une réponse, pas un pied de message.
  const answers = [...text.matchAll(ANSWER_MARKER_RE)].find((marker) => marker.index > start);
  const end = answers?.index ?? text.length;
  const footer = text
    .slice(start, end)
    .split(SENTENCE_BREAK_RE)
    .filter((part) => !isNotice(part.replace(/\s+/gu, " ")))
    .join("");
  return text.slice(0, start) + footer + text.slice(end);
}

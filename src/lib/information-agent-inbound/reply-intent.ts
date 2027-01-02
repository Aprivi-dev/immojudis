import "server-only";
import { withoutLegalNotice } from "@/lib/information-agent-inbound/legal-notice";
import {
  normalizeEmail,
  replyTextForExtraction,
  replyTextWithSignature,
} from "@/lib/information-agent-inbound/text";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";
import { UUID_SOURCE } from "@/lib/uuid";

export function findInboundToken(
  addresses: readonly string[],
  inboundDomain: string,
): string | null {
  const tokens = collectInboundTokens(addresses, inboundDomain);
  return tokens.length === 1 ? tokens[0] : null;
}

const CONTACT_VERB = String.raw`(?:re)?(?:contacter|[ée]crire|solliciter|relancer|d[ée]marcher|d[ée]ranger|harceler|envoyer|adresser)`;
const CONTACT_NOUN = String.raw`(?:envois|messages?|courriels?|e-?mails?|mails?|sollicitations?|relances?|d[ée]marchages?|courriers?)`;

const NO_MORE_CONTACT = String.raw`ne\s+plus\s+(?:jamais\s+)?[êe]tre\s+(?:re)?(?:contact|sollicit|relanc|d[ée]march|d[ée]rang|importun)[ée]e?s?(?![\p{L}\p{N}])`;

const BEING_CONTACTED = String.raw`[êe]tre\s+(?:re)?(?:contact|sollicit|d[ée]march|relanc|d[ée]rang)[ée]e?s?(?!\p{L})`;
const MESSAGES = String.raw`(?:${CONTACT_NOUN}|demandes?)(?!\p{L})`;

/**
 * « Nous ne souhaitons plus … » : strict seulement si la phrase s'arrête là, nous désigne ou refuse nos messages, et
 * n'est pas une parole rapportée. Contactés « par les candidats » ou « par téléphone » : une personne tranche.
 */
const SENTENCE_ENDS = String.raw`(?=\s*(?:[.!…]|$|\n\s*\n)|[\s,;]+(?:merci|svp|s['’]il\s+vous|(?:bien\s+)?cordialement)(?!\p{L}))`;
const FROM_US = String.raw`\s+(?:par\s+(?:vous|immojudis|vos\s+(?:services|[ée]quipes|soins|outils)|votre\s+(?:site|service|soci[ée]t[ée]|[ée]quipe|plateforme|entreprise))|de\s+votre\s+part)(?!\p{L})`;
const WE_REFUSE_YOUR_CONTACT = new RegExp(
  String.raw`(?<![«“":]\s*)(?<!\p{L})nous\s+ne\s+(?:souhaitons|voulons|d[ée]sirons|tenons)\s+plus\s+(?:(?:${BEING_CONTACTED}|rien\s+recevoir|recevoir\s+(?:aucune?|de|des|ces|d['’]autres)\s*${MESSAGES})(?:${FROM_US}|${SENTENCE_ENDS})|recevoir\s+(?:(?:aucun|un\s+seul)\s+de\s+)?vos\s+${MESSAGES}|(?:de\s+)?(?:contact|nouvelles?)\s+de\s+votre\s+part(?!\p{L}))(?![^.!?]*(?<!\p{L})(?:uniquement|seulement|mais|sauf|hors|t[ée]l[ée]phone)(?!\p{L}))`,
  "iu",
);

/**
 * « Ne plus être contacté » seul sur sa ligne : c'est aussi le libellé du lien d'opposition de notre email. Il ne vaut
 * demande qu'une fois notre message retiré. Sous « [Dans notre message] », il peut être le nôtre : une personne le lit.
 */
const OWN_LINK_LABEL_PATTERN = unicodeWordBoundaries(
  new RegExp(String.raw`(?<!\[Dans notre message\]\n)^[ \t]*${NO_MORE_CONTACT}[ \t.!…,]*$`, "imu"),
);

/**
 * Demandes explicites de ne plus être contacté : elles valent opposition sans relecture. Une
 * opposition manquée est plus grave qu'une opposition de trop (art. 21 RGPD). Les `\b` sont
 * réécrits en frontières Unicode (voir `unicode-boundaries.ts`).
 */
const EXPLICIT_OPT_OUT_PATTERNS: RegExp[] = [
  // « STOP » seul sur une ligne, ou suivi d'une formule courte.
  /(?:^|\n)\s*(?:stop|unsubscribe|désinscription|desinscription)(?:[\s,]+merci)?\s*[.!…]*\s*$/imu,
  /(?:^|\n)\s*stop(?:\s*[.!,;:…-]+|\s+(?:svp|s['’]il\s+vous\s+pla[iî]t|merci|please|aux\s+(?:mails|e-?mails|messages|courriels|d[ée]marchages|sollicitations|relances)|[àa]\s+(?:vos|ces)\s+\p{L}+))/imu,
  // Formules courantes, quelle que soit la politesse qui les précède (« Veuillez », « Je vous
  // demande de »…), avec « jamais », « re- » ou « m'envoyer ».
  new RegExp(
    String.raw`\bne\s+plus\s+(?:jamais\s+)?(?:me|nous|m['’]|n['’])\s*${CONTACT_VERB}\b|\bne\s+plus\s+(?:jamais\s+)?(?:me|nous)\s+adresser\s+(?:de|vos)\b`,
    "iu",
  ),
  new RegExp(
    String.raw`\bne\s+(?:m['’]|nous\s+|me\s+)\s*(?:re)?(?:[ée]crivez|contactez|sollicitez|relancez|d[ée]marchez|d[ée]rangez|harcelez|envoyez)\s+(?:plus|jamais)\b|\bn['’](?:[ée]crivez|envoyez)\s+plus\b`,
    "iu",
  ),
  // « Arrêtez de m'écrire », « cessez vos envois », « stoppez ces mails ».
  new RegExp(
    String.raw`\b(?:arr[êe]tez|cessez|stoppez)\s+(?:de\s+(?:me|nous|m['’])\s*${CONTACT_VERB}|(?:vos|ces|les)\s+${CONTACT_NOUN})\b`,
    "iu",
  ),
  // « Veuillez cesser … contact / envois », « je vous prie d'arrêter de … ».
  new RegExp(
    String.raw`\b(?:veuillez|merci\s+de|je\s+vous\s+(?:prie|demande)\s+(?:de|d['’]))\s*(?:cesser|arr[êe]ter|stopper)\b[^.!?\n]{0,60}?(?:contact|${CONTACT_NOUN.slice(3, -1)}|sollicit|relance|d[ée]march)`,
    "iu",
  ),
  /\bje\s+vous\s+interdis\s+de\s+(?:me|nous)\s+(?:contacter|[ée]crire|solliciter|relancer)\b/iu,
  // Désinscription, y compris au milieu d'une phrase.
  /\bje\s+(?:me\s+)?d[ée]sabonne\b|\bd[ée]sabonnez[-\s]?(?:moi|nous)\b|\bd[ée]sinscrivez[-\s]?(?:moi|nous)\b|\b(?:me|nous)\s+d[ée]sinscrire\b|\b(?:ma|notre)\s+d[ée]sinscription\b|\bdemande\s+de\s+d[ée]sinscription\b|\bunsubscribe\s+(?:me|us)\b/iu,
  // Retrait des listes et du fichier.
  /\b(?:retirez|retirer|supprimez|supprimer|effacez|effacer|enlevez|enlever|radiez|radier)[-\s]*(?:moi|nous)\b/iu,
  /\b(?:retirez|retirer|supprimez|supprimer|effacez|effacer|enlevez|enlever|radiez|radier)\s+(?:mon|ma|mes|notre|nos)\s+(?:adresse|e-?mail|mail|courriel|coordonn[ée]es|contact|donn[ée]es)\b/iu,
  /\b(?:me|nous)\s+(?:retirer|supprimer|enlever|radier)\s+(?:de|d['’])\s*(?:votre|vos|la|toute|tout|l['’])/iu,
  // « Je ne souhaite plus … » : être contacté, sollicité, démarché, recevoir vos messages ou rien.
  /\bje\s+ne\s+(?:souhaite|veux|d[ée]sire|tiens)\s+plus\s+(?:[êe]tre\s+(?:contact|sollicit|d[ée]march|relanc|d[ée]rang)[ée]e?s?|recevoir\s+(?:aucun|de|des|vos|ces|d['’]autres)\b|rien\s+recevoir|(?:de\s+)?(?:contact|nouvelles?)\s+de\s+votre\s+part)(?![\p{L}\p{N}])/iu,
  WE_REFUSE_YOUR_CONTACT,
  // « Je souhaite ne plus être contacté », « vous ne nous solliciterez plus ».
  new RegExp(
    String.raw`\b(?:merci|veuillez|pri(?:e|ons)|souhait\p{L}*|demand\p{L}*|voudrai\p{L}*|veux|voulons|d[ée]sir\p{L}*)\b[^.!?\n]{0,30}?\b${NO_MORE_CONTACT}`,
    "iu",
  ),
  /\bne\s+(?:me\s+|m['’]|nous\s+)\s*(?:re)?(?:contacter|[ée]crir|solliciter|relancer|d[ée]marcher|d[ée]ranger)(?:ez|a|ont)\s+(?:plus|jamais)\b/iu,
  // Droit d'opposition et d'effacement exercé.
  /\bje\s+(?:m['’]oppose|nous\s+opposons)\s+(?:à|a|au|aux)\s+(?:tou(?:t|te|s|tes)\s+|ce\s+|cette\s+|votre\s+|vos\s+)?(?:traitement|contact|d[ée]marchage|utilisation|usage|envois?|sollicitations?|donn[ée]es)\b|\bj['’]exerce\s+(?:mon|notre)\s+droit\s+d['’]opposition\b/iu,
  /\b(?:supprim(?:ez|er)|effa[çc](?:ez|er))\s+(?:toutes\s+)?(?:mes|nos)\s+donn[ée]es(?:\s+personnelles)?\b|\bdroit\s+(?:à|a)\s+l['’]effacement\b/iu,
  // Anglais.
  /\bplease\s+(?:remove|unsubscribe|delete)\s+(?:me|us|my)\b|\bdo\s+not\s+(?:contact|email|write\s+to)\s+(?:me|us)\b|\bdon['’]t\s+(?:contact|email)\s+(?:me|us)\b|\bstop\s+(?:contacting|emailing|sending|writing\s+to)\s+(?:me|us)\b|\bremove\s+(?:me|us)\s+from\b|\bopt[-\s]?out\b/iu,
  // Formules d'origine.
  /\bne\s+(?:m['’]|nous\s+)[ée]crivez\s+plus\b|\bne\s+(?:me|nous)\s+(?:sollicitez|relancez)\s+plus\b/iu,
  /\bcessez\s+(?:vos\s+(?:envois|messages|courriels|e-?mails|sollicitations|relances)|de\s+(?:me|nous)\s+(?:contacter|[ée]crire|solliciter|relancer))\b/iu,
  /\bje\s+ne\s+(?:souhaite|veux|d[ée]sire)\s+plus\s+(?:être\s+(?:contact|sollicit)[ée]e?s?|recevoir\s+(?:vos|de|ces)\s+(?:e-?mails?|courriels?|messages?|sollicitations?|demandes?))\b/iu,
  /\bje\s+m['’]oppose\s+au\s+traitement\s+de\s+mes\s+donn[ée]es\b/iu,
  /\b(?:merci\s+de\s+ne\s+plus\s+(?:me|nous)\s+contacter|merci\s+de\s+(?:supprimer|retirer)\s+(?:mon\s+adresse|moi|nous)(?:\s+de\s+vos\s+listes?)?|(?:supprimez|retirez)\s+mon\s+adresse(?:\s+de\s+vos\s+listes?)?|ne\s+(?:me|nous)\s+contact(?:e|ez|er)\s+plus|retirez[-\s]?(?:moi|nous)(?:\s+de\s+vos\s+listes?)?|supprimez[-\s]?(?:moi|nous)(?:\s+de\s+vos\s+listes?)?|je\s+m['’]oppose\s+à\s+(?:tout|ce|votre)\s+contact|please\s+(?:remove|unsubscribe)\s+me|do\s+not\s+contact\s+me\s+again)\b/iu,
].map(unicodeWordBoundaries);

const STRICT_OPT_OUT_PATTERNS: RegExp[] = [...EXPLICIT_OPT_OUT_PATTERNS, OWN_LINK_LABEL_PATTERN];

const MY = String.raw`(?:mon|ma|mes|notre|nos)`;
const CONTACT_DATA = String.raw`(?:adresse|e-?mail|mail|courriel|coordonn[ée]es|contact|donn[ée]es|nom|num[ée]ro)\b`;
const ABOUT_ME = String.raw`(?:(?:me|nous)\s+concernant|[àa]\s+(?:mon|notre)\s+sujet|sur\s+(?:moi|nous))\b`;
/** Droits autres que l'opposition. */
const DATA_RIGHTS = String.raw`(?:d['’]acc[èe]s|de\s+rectification|[àa]\s+(?:l['’](?:effacement|oubli)|la\s+(?:limitation|portabilit[ée]|suppression|rectification)))`;

/**
 * Demande d'un droit sur ses données (accès, effacement, rectification, origine de l'adresse). Toujours à la première
 * personne : « vous disposez d'un droit d'accès » est une mention type, ou notre pied. Le « droit d'accès » d'un bien
 * (à la cour, par le passage) n'en est pas un.
 */
const DATA_RIGHT_PATTERNS: RegExp[] = [
  new RegExp(
    String.raw`\b(?:effacement|suppression|retrait|rectification|limitation|portabilit[ée]|origine|provenance|source)\s+(?:du\s+traitement\s+)?(?:de\s+)?(?:(?:toutes|l['’]ensemble\s+de)\s+)?${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:acc[èe]s\s+[àa]|copie\s+de|communication\s+de|acc[ée]der\s+[àa])\s+(?:(?:toutes|l['’]ensemble\s+de)\s+)?${MY}\s+donn[ée]es\b`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:exer[cç]\p{L}*|invoqu\p{L}*|(?:faire|fais|faisons)\s+valoir|demand\p{L}*|au\s+titre\s+de|en\s+vertu\s+de)\s+(?:${MY}|le|un)\s+droits?\s+${DATA_RIGHTS}(?!\s+(?:[àa]|aux?|par|sur|depuis|de|du)\b(?!\s+(?:${MY}\s+|les\s+|l['’]ensemble\s+de\s+${MY}\s+)?donn[ée]es))`,
    "iu",
  ),
  // « Merci de rectifier mes coordonnées », « veuillez me communiquer mes données ».
  new RegExp(
    String.raw`\b(?:rectifi|corrig)(?:er|ez)\s+${MY}\s+${CONTACT_DATA}|\b(?:me|nous|m['’]|moi)\s*(?:communiquer|transmettre|envoyer|fournir|adresser)\s+${MY}\s+donn[ée]es\b`,
    "iu",
  ),
  // « Je souhaite exercer mes droits » : la phrase s'arrête là, ou parle de données.
  /\bexer[cç]\p{L}*\s+(?:mes|nos)\s+droits(?=\s*(?:[.!…;,\n]|$)|[^.!?\n]{0,40}\bdonn[ée]es\b)/iu,
  // « D'où tenez-vous mon adresse ? », « qui vous a communiqué nos coordonnées ? ».
  new RegExp(
    String.raw`(?:\bd['’]o[ùu]|\b(?:de|par)\s+qui|\bcomment|\bo[ùu])\s+(?:tenez|avez|d[ée]tenez|connaissez|vien|provien|sor)\p{L}*[^.!?\n]{0,30}?\b${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  new RegExp(
    String.raw`\bqui\s+vous\s+a\s+(?:donn|communiqu|transmi|fourni|indiqu)\p{L}*\s+${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  // « Quelles données détenez-vous à mon sujet ? », « les informations que vous avez sur moi ».
  new RegExp(String.raw`\bdonn[ée]es\b[^.!?\n]{0,40}?\b${ABOUT_ME}`, "iu"),
  new RegExp(
    String.raw`\binformations\b[^.!?\n]{0,20}?\b(?:d[ée]tenez|poss[ée]dez|conservez|stockez|avez|disposez)\b[^.!?\n]{0,20}?\b${ABOUT_ME}`,
    "iu",
  ),
  /\bquelles\s+donn[ée]es\s+(?:d[ée]tenez|poss[ée]dez|conservez|stockez|traitez)[-\s]vous\b(?!\s+(?:sur|pour)\s+(?:le|la|les|l['’]|ce|cet|cette)(?!\p{L}))/iu,
];

/**
 * Mots qui, sans former une demande explicite, laissent penser que le professionnel veut être
 * laissé tranquille (spam, plainte, CNIL, données personnelles, « arrêtez »…) ou exerce un droit sur
 * ses données. Ils n'enregistrent aucune opposition mais envoient la réponse en relecture avec le motif `possible_opposition`.
 */
const LOOSE_OPT_OUT_PATTERNS: RegExp[] = [
  ...DATA_RIGHT_PATTERNS,
  /\b(?:spam|pourriel|harc[èe]l\w*|importun\w*|intrusi\w*|ind[ée]sirable\w*|abusi\w*)\b/iu,
  /\b(?:plainte|cnil|rgpd|gdpr|donn[ée]es\s+personnelles|protection\s+des\s+donn[ée]es|base\s+l[ée]gale|licit[ée]\s+du\s+traitement)\b/iu,
  /\b(?:d[ée]sabonn\w*|d[ée]sinscri\w*|unsubscribe|opt[-\s]?out|opposition|m['’]oppose|nous\s+opposons)\b/iu,
  /\b(?:arr[êe]t(?:ez|er|e)|cess(?:ez|er)|stopp?(?:ez|er)?|interdi\w*|refus(?:e|ons)\s+(?:tout|toute))\b/iu,
  // « Le créancier s'oppose à toute visite » parle du bien, pas de notre message.
  /\b(?:s['’]oppose(?:nt)?(?!\s+(?:aux|[àa]\s+(?:toutes?\s+(?:les\s+)?|la\s+|les\s+|une\s+|cette\s+|ces\s+)?)\s*visites?\b)|sans\s+(?:mon|notre|son)\s+(?:accord|autorisation|consentement))\b/iu,
  // Nos propres mots, recopiés : « Ne plus être contacté : https://… », « Nous ne vous solliciterons plus ».
  new RegExp(String.raw`\b${NO_MORE_CONTACT}`, "iu"),
  /\bne\s+(?:plus\s+)?(?:vous|nous|me|m['’])\s*(?:re)?(?:contact|sollicit|relanc|[ée]cri[rv])\p{L}*\s+plus\b/iu,
  /\b(?:d[ée]marchage|prospection|publicit[ée]|sollicitations?\s+(?:commerciales?|non\s+sollicit[ée]es?))\b/iu,
  /\b(?:comment|pourquoi|o[ùu])\s+(?:avez|avons)[-\s]?(?:vous|nous)\s+(?:obtenu|eu|trouv[ée])\s+(?:mon|notre|mes|nos)\b/iu,
  // Menace de réclamation ou de poursuites contre nous, sans le mot « CNIL » ni « plainte ».
  /\b(?:je|nous)\b[^.!?\n]{0,60}\br[ée]clamation\b/iu,
  /\bautorit[ée]s?\s+de\s+(?:contr[ôo]le|protection)\b|\b(?:saisi|signal|alert)\p{L}*\b[^.!?\n]{0,40}\bautorit[ée]s?\b/iu,
  /\b(?:poursui\p{L}*|agir|action|recours)\b[^.!?\n]{0,40}\b(?:contre\s+vous|[àa]\s+votre\s+(?:encontre|[ée]gard))\b/iu,
  /\bvous\s+mett?\p{L}*\s+en\s+demeure\b|\bvos\s+(?:agissements|pratiques|proc[ée]d[ée]s|m[ée]thodes)\b/iu,
  // Refus implicites (audit du 24/11/2026) : « Inutile de me relancer », « Je vous saurais gré de m'oublier »,
  // « Je ne donne pas suite à ce type de demande », « Je ne souhaite pas répondre ». Bornés à la demande
  // elle-même : « je ne donne pas suite à l'offre précédente » ou « je ne souhaite pas répondre sur ce point »
  // ne sont pas des refus.
  /\binutile\s+de\s+(?:(?:me|nous)\s+|m['’]\s*)?(?:re)?(?:contacter|[ée]crire|solliciter|relancer|rappeler|insister)\b/iu,
  /\b(?:m['’]|nous\s+)oubli(?:er|ez)\b|\boubliez[-\s]+(?:moi|nous)\b/iu,
  // Plus de contact, quel que soit le sujet, qui peut être un tiers (« le débiteur ne souhaite plus être contacté »).
  new RegExp(
    String.raw`\b(?:ne\s+(?:souhait|v[eo]u|d[ée]sir|tien|tenons)\p{L}*\s+(?:plus|pas)|refus\p{L}*)\s+(?:jamais\s+)?(?:d['’]|de\s+)?\s*(?:${BEING_CONTACTED}|rien\s+recevoir\b|(?:recevoir\s+)?(?:(?:aucune?|un\s+seul|de|des|vos|ces|telles?|tels?|autres)\s+|d['’]\s*)*(?:${MESSAGES}|contacts?\b|nouvelles?\s+de\s+votre\s+part\b)|que\s+(?:vous|votre|vos|immojudis|l['’]on|on)\b[^.!?]{0,40}\b(?:contact|sollicit|d[ée]march|relanc|d[ée]rang|[ée]criv|envoy)\p{L}*)`,
    "iu",
  ),
  new RegExp(
    String.raw`(?:^|[.!?])\s*plus\s+(?:jamais\s+)?(?:de|d['’]|aucune?|un\s+seul)\s*(?:${MESSAGES}|contacts?\b)`,
    "imu",
  ),
  /\blaiss(?:ez|er)[-\s]+(?:moi|nous)\s+(?:tranquilles?|en\s+paix)\b|\bfich(?:ez|er)[-\s]+(?:moi|nous)\s+la\s+paix\b/iu,
  /\bray(?:er|ez)\b[^.!?\n]{0,40}\b(?:listes?|fichiers?|bases?|destinataires?|envois|contacts?)\b|\bray(?:er|ez)[-\s]+(?:moi|nous)\b/iu,
  // Refus que l'IA lise la réponse : elle n'est pas lue.
  /\b(?:refus\p{L}*|oppos\p{L}*|interdi\p{L}*|n['’]autoris\p{L}*|n['’]accept\p{L}*|ne\b[^.!?\n]{0,25}\bpas)\b[^.!?\n]{0,60}\b(?:ia|intelligence\s+artificielle|(?:analyse|lecture|traitement)\s+automati\p{L}*|algorithmes?)\b/iu,
  /\bne\s+(?:(?:donne|donnons|donnerai|donnerons)\s+pas|(?:souhaite|souhaitons|veux|voulons|peux|pouvons)\s+pas\s+donner)\s+(?:de\s+)?suite(?=\s*(?:[.!…;,\n]|$)|\s+(?:à|a)\s+(?:votre|vos|ce|cette|ces)\s+(?:(?:type|genre)\s+de\s+)?(?:demandes?|sollicitations?|messages?|courriels?|e-?mails?|requ[êe]tes?)\b)/iu,
  /\bne\s+(?:souhaite|souhaitons|veux|voulons)\s+pas\s+(?:y\s+|vous\s+)?r[ée]pondre(?=\s*(?:[.!…;,\n]|$)|\s+(?:à|a)\s+(?:votre|vos|ce|cette|ces)\s+(?:(?:type|genre)\s+de\s+)?(?:demandes?|sollicitations?|messages?|courriels?|e-?mails?|questionnaires?)\b)/iu,
].map(unicodeWordBoundaries);

/**
 * Demande de retrait de ce qui est affiché, sans demande de ne plus être contacté (« merci de retirer de votre
 * fiche les informations… », « ne publiez plus ma réponse ») : rien n'est enregistré, la réponse va en relecture
 * avec le motif `possible_opposition`. Un retrait se fait au registre dans le mois (runbook de l'agent, lot C).
 */
const WITHDRAWAL_REQUEST_PATTERNS: RegExp[] = [
  /\b(?:retir|supprim|effa[cç]|enlev|ôt)(?:ez|er)\b[^.!?\n]{0,80}\b(?:fiches?|site|annonces?|pages?|publications?|mentions?)\b/iu,
  /\b(?:retrait|suppression)\s+(?:de\s+|des\s+|d['’]une?\s+)?(?:(?:mes|nos|ces|les|vos)\s+)?(?:informations?|donn[ée]es|r[ée]ponses?|mentions?|publications?)\b/iu,
  /\b(?:je|nous)\s+(?:(?:vous|en|le|la|les)\s+)*demand\p{L}*\s+(?:donc\s+)?(?:ce|cette|le|la|leur|son)\s+(?:retrait|suppression)\b/iu,
  /\bne\s+(?:(?:plus|pas|rien|jamais)\s+)?(?:(?:le|la|les|l['’]|y|en)\s*)?(?:publi|affich|diffus|mentionn|divulgu)(?:ez|er)\b|\bne\s+(?:(?:le|la|les)\s+)?(?:publiez|affichez|diffusez|mentionnez)\s+(?:plus|pas|rien|jamais)\b/iu,
].map(unicodeWordBoundaries);

export function detectInformationAgentWithdrawalRequest(bodyText: string): boolean {
  const text = replyBodyForOptOut(bodyText);
  return Boolean(text) && WITHDRAWAL_REQUEST_PATTERNS.some((pattern) => pattern.test(text));
}

function plainSpaces(text: string): string {
  return text.replace(/\u00a0/g, " ");
}

function replyBodyForOptOut(bodyText: string): string {
  return withoutLegalNotice(plainSpaces(replyTextForExtraction(bodyText))).trim();
}

/**
 * Detect an explicit request to stop contact in the authenticated sender's
 * reply. Quoted history is removed before this helper is called so an old
 * message cannot unsubscribe a contact by being forwarded back to us.
 */
export function detectInformationAgentContactOptOut(bodyText: string): boolean {
  const text = replyBodyForOptOut(bodyText);
  if (!text) return false;
  return STRICT_OPT_OUT_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Même recherche quand notre message n'est pas connu (réponse sans jeton, message sans dossier) : le libellé seul de
 * notre lien peut venir de notre propre email cité, il ne compte pas. Rattachée, la réponse est relue avec notre
 * message (`cleanInboundReply`) ; sans dossier, une personne la lit.
 */
export function detectOptOutWithoutOwnMessage(bodyText: string): boolean {
  const text = replyBodyForOptOut(bodyText);
  return EXPLICIT_OPT_OUT_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Reply that does not ask in so many words to stop contact but uses the vocabulary of a complaint or
 * of an objection, or asks to withdraw what is displayed. No opposition is recorded; a human reads it
 * first (`possible_opposition`), and nothing is extracted from it. Read under the signature too;
 * only a recognised legal notice (`legal-notice.ts`) does not count.
 */
export function detectPossibleInformationAgentContactOptOut(bodyText: string): boolean {
  if (detectInformationAgentContactOptOut(bodyText)) return false;
  return usesOptOutWording(withoutLegalNotice(plainSpaces(replyTextWithSignature(bodyText))));
}

function usesOptOutWording(text: string): boolean {
  return [
    ...LOOSE_OPT_OUT_PATTERNS,
    ...WITHDRAWAL_REQUEST_PATTERNS,
    // Demande explicite écrite sous la signature : une personne la confirme.
    ...STRICT_OPT_OUT_PATTERNS,
  ].some((pattern) => pattern.test(text));
}

/**
 * Opposition ou demande de retrait n'importe où dans le message reçu, historique et citation compris, où elle peut
 * être celle d'un confrère : la réponse n'est pas lue, une personne tranche.
 */
export function detectOptOutAnywhere(receivedText: string): boolean {
  const text = withoutLegalNotice(plainSpaces(receivedText).replace(/^[>\s]*>[ \t]?/gmu, ""));
  return [...STRICT_OPT_OUT_PATTERNS, ...WITHDRAWAL_REQUEST_PATTERNS].some((pattern) =>
    pattern.test(text),
  );
}

/** Des mots d'opposition ont-ils été mis de côté parce qu'ils sont dans une mention type de pied de message ? */
export function hasSetAsideLegalNotice(bodyText: string): boolean {
  const text = plainSpaces(replyTextWithSignature(bodyText));
  return usesOptOutWording(text) && !usesOptOutWording(withoutLegalNotice(text));
}

/** Refus de répondre : « je ne communique aucune information », « tenu au secret professionnel ». */
const REFUSAL_PATTERNS: RegExp[] = [
  /\bne\s+(?:peux|pouvons|souhaite|souhaitons|veux|voulons|saurais|saurions)\s+(?:pas\s+)?(?:vous\s+|y\s+)?(?:communiquer|transmettre|fournir|donner|r[ée]pondre|renseigner)\b/iu,
  /\bne\s+(?:vous\s+)?(?:communiqu|transmet|fourni|donn|r[ée]pond)\p{L}*\s+(?:pas|aucune?|rien)\b/iu,
  /(?:^|[.!?\n])\s*non\s*,?\s+merci\b(?!\s+(?:de\s|d['’]))|\binutile\s+d['’]insister\b/iu,
  /\b(?:refus(?:e|ons)|tenue?s?\s+(?:au|par\s+le)\s+secret|secret\s+professionnel\s+(?:m['’]|nous\s+)interdi\p{L}*)\b/iu,
].map(unicodeWordBoundaries);

export function detectRefusalToAnswer(text: string): boolean {
  return REFUSAL_PATTERNS.some((pattern) => pattern.test(text));
}

const REFERRAL_PATTERNS: RegExp[] = [
  // « Je n'occupe pas pour cette vente » (l'avocat n'est pas constitué), pas « je n'occupe pas le bien ».
  /\b(?:je|nous)\s+n['’]occup(?:e|ons)\s+(?:pas|plus)\b(?!\s+(?:les?|la|l['’]|ce|cet|cette)(?!\p{L}))/iu,
  // « Voyez avec Me Martin », « merci de vous adresser à l'avocat poursuivant ».
  /\b(?:[Vv]oyez|[Vv]oir|[Aa]dress(?:er|ez)|[Rr]approch(?:er|ez)|[Cc]ontact(?:er|ez)|[Ii]nterrog(?:er|ez))\b[^.!?\n]{0,40}?(?:\b(?:Me|Mes|Ma[îi]tre|MAÎTRE)\b\.?\s+\p{Lu}|\b(?:l['’]|un\s+autre\s+|un\s+|son\s+)avocate?\b)/u,
].map(unicodeWordBoundaries);

/** Renvoi vers un confrère. Ce n'est pas un « mauvais destinataire ». Pour une visite ou le cahier, c'est une réponse. */
export function detectReferralToColleague(bodyText: string): boolean {
  return replyTextForExtraction(bodyText)
    .split(/(?<=[!?\n]|(?<!\bMe)\.)\s*/u)
    .some(
      (sentence) =>
        !/visit|cahier|cl[ée]s|d[ée]p[ôo]t/iu.test(sentence) &&
        REFERRAL_PATTERNS.some((pattern) => pattern.test(sentence)),
    );
}

export type InformationAgentReplyIntent = "opposition" | "agreement" | "ambiguous";

// Short, unambiguous confirmations ("oui", "d'accord", "confirmé"…) with no negation.
const EXPLICIT_AGREEMENT = unicodeWordBoundaries(
  /\b(?:oui|d['’]accord|bien\s+volontiers|volontiers|avec\s+plaisir|confirm[ée]s?|je\s+confirme|c['’]est\s+exact|ci[-\s]?joint(?:e|es|s)?|veuillez\s+trouver|pi[èe]ces?\s+jointes?)\b/iu,
);
const NEGATION = unicodeWordBoundaries(
  /\b(?:non|pas|jamais|aucun(?:e)?|refus(?:e|ons)?|impossible|n['’](?:est|ai|avons|a)\b|ne\s+\w+\s+pas)\b/iu,
);

/**
 * Classifies a reply from an authenticated sender. Only two outcomes are trusted without a
 * human: an explicit request to stop contact, and an explicit agreement or answer (information
 * extracted, or a plain confirmation without negation). Anything else is "ambiguous" and goes to
 * human review instead of being closed automatically. `hasEvidence` also counts the body kept for
 * reading; `hasAnswer` only what the reply gives (a value or a document): without it, a refusal
 * to answer is never an agreement.
 */
export function classifyInformationAgentReplyIntent(
  bodyText: string,
  { hasEvidence, hasAnswer = hasEvidence }: { hasEvidence: boolean; hasAnswer?: boolean },
): InformationAgentReplyIntent {
  if (detectInformationAgentContactOptOut(bodyText)) return "opposition";
  const text = replyTextForExtraction(bodyText)
    .replace(/\u00a0/g, " ")
    .trim();
  if (!text) return hasEvidence ? "agreement" : "ambiguous";
  if (!hasAnswer && detectRefusalToAnswer(text)) return "ambiguous";
  if (NEGATION.test(text)) return hasEvidence ? "agreement" : "ambiguous";
  if (hasEvidence || EXPLICIT_AGREEMENT.test(text)) return "agreement";
  return "ambiguous";
}

export function collectInboundTokens(
  addresses: readonly string[],
  inboundDomain: string,
): string[] {
  const expectedDomain = inboundDomain.trim().toLowerCase();
  const localPartPattern = new RegExp(`^enquete\\+(${UUID_SOURCE})$`, "i");
  const tokens = new Set<string>();
  for (const address of addresses) {
    const email = normalizeEmail(address);
    const separatorIndex = email.lastIndexOf("@");
    if (separatorIndex <= 0 || email.slice(separatorIndex + 1) !== expectedDomain) continue;
    const match = localPartPattern.exec(email.slice(0, separatorIndex));
    if (match?.[1]) tokens.add(match[1].toLowerCase());
  }
  return [...tokens];
}

/**
 * « Ce n'est pas moi » : le destinataire dit qu'il n'est pas la bonne personne (pas l'avocat ou le notaire de cette
 * vente, vente qui ne le concerne pas, erreur de destinataire). Détection prudente par mots-clés :
 * - `strong` : formules sans ambiguïté. Pour un envoi du pilote, arrêt automatique de celui-ci ; l'identité ne
 *   repasse qu'en validation manuelle.
 * - `possible` : vocabulaire voisin (pas concerné, autre cabinet, confrère, plus en charge). Aucun arrêt : le doute
 *   envoie la réponse en relecture humaine (`possible_wrong_recipient`).
 * L'historique cité ne donne jamais `strong` : un ancien message transféré n'arrête pas le pilote.
 */
export type WrongRecipientSignal = "strong" | "possible";

const WE_ARE_NOT = String.raw`\b(?:je\s+ne\s+suis|nous\s+ne\s+sommes)\s+pas`;
const THIS_SALE = String.raw`(?:ce\s+dossier|cette\s+(?:vente|affaire))`;
const IN_CHARGE = String.raw`(?:en\s+charge|charg[ée]e?s?)`;
const PROFESSIONAL = String.raw`(?:avocate?s?|notaires?|commissaires?\s+de\s+justice|[ée]tude|cabinet|service|organisat(?:eur|rice)s?|gestionnaires?)`;
/** La phrase s'arrête là : « directement », « mais », « sauf » ou « seule » la nuancent, une personne tranche. */
const NOTHING_ADDED = String.raw`(?:${SENTENCE_ENDS}|(?=\s*[,;:]))(?![\s,;:]*(?:mais|sauf|hormis|seul\p{L}*|uniquement)(?!\p{L}))`;

const STRONG_WRONG_RECIPIENT_PATTERNS: RegExp[] = [
  /\bce\s+n['’]est\s+pas\s+moi\b/iu,
  /(?<!\bcas\s+d['’])\berreur\s+de\s+destinataire\b|(?<!\br[ée]pondez\s*[«“"]\s*)\bmauvais\s+destinataire\b|\bmauvaise\s+adresse\b/iu,
  /\bje\s+ne\s+suis\s+pas\s+(?:l['’]|le\s+|la\s+|votre\s+)?(?:avocat(?:e)?\s+(?:poursuivant(?:e)?|de\s+(?:ce|cette)\s+(?:dossier|vente|affaire))|bon\s+interlocuteur|bonne\s+personne|bon\s+destinataire|destinataire\s+(?:de\s+ce|concern))/iu,
  new RegExp(
    String.raw`${WE_ARE_NOT}\s+concern[ée]e?s?\s+par\s+(?:${THIS_SALE}|ce\s+bien)\b`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<!\b(?:si|pas\s+que|de)\s+)\b(?:${THIS_SALE}|la\s+vente|ce\s+bien)\s+ne\s+(?:me|nous)\s+concerne\s+pas${NOTHING_ADDED}`,
    "iu",
  ),
  new RegExp(
    String.raw`${WE_ARE_NOT}\s+(?:${IN_CHARGE}|(?:l['’]|(?:les?|la|une?)\s+)${PROFESSIONAL}(?:\s+${IN_CHARGE})?)\s+de\s+${THIS_SALE}${NOTHING_ADDED}`,
    "iu",
  ),
  new RegExp(
    String.raw`\bnotre\s+(?:[ée]tude|cabinet|service)\s+ne\s+(?:g[èe]re\s+pas|s['’]occupe\s+pas\s+de)\s+${THIS_SALE}${NOTHING_ADDED}`,
    "iu",
  ),
  /\bvous\s+(?:vous\s+(?:[êe]tes\s+tromp[ée]e?s?|trompez)|avez\s+fait\s+erreur)\b[^.!?\n]{0,40}\b(?:destinataire|adresse|personne)\b/iu,
  /\bi\s+am\s+not\s+the\s+(?:right\s+person|lawyer\s+(?:for|of)\s+this)\b|\bwrong\s+(?:recipient|person|address)\b/iu,
].map(unicodeWordBoundaries);

const POSSIBLE_WRONG_RECIPIENT_PATTERNS: RegExp[] = [
  /\berreur\s+de\s+destinataire\b|\bpas\s+concern[ée]e?\b|\bne\s+(?:traite|traitons)\s+pas\s+ce\b|\bautre\s+cabinet\b|\bconfr[èe]re\b|\bn['’]est\s+pas\s+(?:mon|notre)\s+dossier\b|\bne\s+me\s+concerne\s+pas\b/iu,
  // Avocat de l'autre partie, ou dessaisi du dossier.
  /\b(?:avocate?|conseil)\s+(?:du|de\s+la|des|de\s+l['’])\s*(?:d[ée]bit(?:eur|rice)s?|(?:partie\s+)?saisie?s?|propri[ée]taires?\s+saisie?s?)\b|\b(?:repr[ée]sent|d[ée]fend|assist)\p{L}*\s+(?:le|la|les)\s+(?:d[ée]bit(?:eur|rice)s?|(?:partie\s+)?saisie?s?)\b/iu,
  /\bne\s+(?:suis|sommes)\s+plus\s+(?:en\s+charge|charg[ée]e?s?|saisie?s?|l['’]avocate?|le\s+conseil|constitu[ée]e?s?)\b|\bn['’]interv(?:iens|enons|ient)\s+plus\b|\bne\s+repr[ée]sent\p{L}*\s+plus\b/iu,
].map(unicodeWordBoundaries);

export function detectWrongRecipientSignal(bodyText: string): WrongRecipientSignal | null {
  const text = plainSpaces(replyTextForExtraction(bodyText));
  if (STRONG_WRONG_RECIPIENT_PATTERNS.some((pattern) => pattern.test(text))) return "strong";
  return mentionsWrongRecipient(replyTextWithSignature(bodyText)) ? "possible" : null;
}

/** Vocabulaire du mauvais destinataire, où qu'il soit dans le texte. */
export function mentionsWrongRecipient(text: string): boolean {
  const received = plainSpaces(text);
  return [...STRONG_WRONG_RECIPIENT_PATTERNS, ...POSSIBLE_WRONG_RECIPIENT_PATTERNS].some(
    (pattern) => pattern.test(received),
  );
}

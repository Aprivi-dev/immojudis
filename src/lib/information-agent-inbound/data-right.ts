import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";

const MY = String.raw`(?:mon|ma|mes|notre|nos)`;
const CONTACT_DATA = String.raw`(?:adresse|e-?mail|mail|courriel|coordonn[ée]es|contact|donn[ée]es|nom|num[ée]ro)\b`;
const ABOUT_ME = String.raw`(?:(?:me|nous)\s+concern(?:ant|ent|e)|[àa]\s+(?:mon|notre)\s+sujet)\b`;
/** Ne parle de ses données que si la phrase dit qu'on les détient ou qu'on les demande (« concernant notre étude, voir notre site »). */
const ABOUT_MY_OFFICE = String.raw`(?:sur\s+(?:moi|nous)|(?:concernant|relati(?:f|ve)s?\s+[àa]|sur)\s+(?:mon|ma|notre)\s+(?:cabinet|[ée]tude|soci[ée]t[ée]|structure|personne))\b`;
const YOU_HOLD = String.raw`avez|d[ée]tenez|savez|conservez|poss[ée]dez|stockez|gardez`;
/** Quelques mots de la même phrase. */
const WITHIN = String.raw`[^.!?\n]{0,40}?`;
/** Droits autres que l'opposition. */
const DATA_RIGHTS = String.raw`(?:d['’]acc[èe]s|de\s+rectification|[àa]\s+(?:l['’](?:effacement|oubli)|la\s+(?:limitation|portabilit[ée]|suppression|rectification)))`;

/**
 * Demande d'un droit sur ses données (accès, effacement, rectification, origine de l'adresse). Toujours à la première
 * personne : « vous disposez d'un droit d'accès » est une mention type, ou notre pied. Le « droit d'accès » d'un bien
 * (à la cour, par le passage) n'en est pas un.
 */
const DATA_RIGHT_PATTERNS: RegExp[] = [
  new RegExp(
    String.raw`\b(?:effacement|suppression|destruction|retrait|rectification|limitation|portabilit[ée]|origine|provenance|source)\s+(?:du\s+traitement\s+)?(?:de\s+)?(?:(?:toutes|l['’]ensemble\s+de)\s+)?${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:acc[èe]s\s+[àa]|copie\s+de|communication\s+de|acc[ée]der\s+[àa])\s+(?:(?:toutes|l['’]ensemble\s+de)\s+)?${MY}\s+donn[ée]es\b`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:exer[cç]\p{L}*|invoqu\p{L}*|(?:faire|fais|faisons)\s+valoir|demand\p{L}*|au\s+titre\s+de|en\s+vertu\s+de)\s+(?:${MY}|le|un)\s+droits?\s+${DATA_RIGHTS}(?!\s+(?:[àa]|aux?|par|pour|sur|depuis|de|du)\b(?!\s+(?:${MY}\s+|les\s+|l['’]ensemble\s+de\s+${MY}\s+)?donn[ée]es))`,
    "iu",
  ),
  // « Merci de rectifier mes coordonnées », « veuillez me communiquer mes données ».
  new RegExp(
    String.raw`\b(?:(?:rectifi|corrig|anonymis)(?:er|ez)|d[ée]trui(?:re|sez))\s+(?:toutes\s+)?${MY}\s+${CONTACT_DATA}|\b(?:me|nous|m['’]|moi)\s*(?:communiquer|transmettre|envoyer|fournir|adresser)\s+${MY}\s+donn[ée]es\b`,
    "iu",
  ),
  // « Je souhaite exercer mes droits » : la phrase s'arrête là, ou parle de données.
  /\bexer[cç]\p{L}*\s+(?:mes|nos)\s+droits(?=\s*(?:[.!…;,\n]|$)|[^.!?\n]{0,40}\bdonn[ée]es\b)/iu,
  // « D'où tenez-vous mon adresse ? », « par quel biais avez-vous eu nos coordonnées ? », « comment vous êtes-vous procuré… ».
  new RegExp(
    String.raw`(?:\bd['’]o[ùu]|\b(?:de|par|aupr[èe]s\s+de|gr[âa]ce\s+[àa]|via)\s+qui|\bcomment|\bo[ùu]|\b(?:par|via|de|dans|sur)\s+quel(?:le)?s?\s+\p{L}+)\s+(?:vous\s+)?(?:tenez|avez|[êe]tes|d[ée]tenez|connaissez|vien|provien|sor|procur|obten|trouv|r[ée]cup[ée]r)\p{L}*${WITHIN}\b${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  new RegExp(
    String.raw`\bqui\s+vous\s+a\s+(?:donn|communiqu|transmi|fourni|indiqu)\p{L}*\s+${MY}\s+${CONTACT_DATA}`,
    "iu",
  ),
  // « Quelles données détenez-vous à mon sujet ? », « toute information me concernant », « ce que vous avez sur moi ».
  new RegExp(
    String.raw`\bdonn[ée]es\b${WITHIN}\b(?:${ABOUT_ME}|sur\s+(?:moi|nous)\b)|(?<!\bpour\s+(?:tout|toute|plus\s+d['’])\s*)\b(?:informations?|renseignements?|[ée]l[ée]ments)\b${WITHIN}\b${ABOUT_ME}`,
    "iu",
  ),
  new RegExp(
    String.raw`\bque\s+vous\s+(?:${YOU_HOLD})\b${WITHIN}\b(?:${ABOUT_ME}|${ABOUT_MY_OFFICE})`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:${YOU_HOLD})[-\s]vous\b${WITHIN}\b(?:${ABOUT_MY_OFFICE}|de\s+(?:moi|nous)\b)|\b(?:effac|supprim|d[ée]trui|rectifi|copie)\p{L}*\s[^.!?\n]{0,30}?\b(?:donn[ée]es|informations?|renseignements?|[ée]l[ée]ments)\s[^.!?\n]{0,30}?\b${ABOUT_MY_OFFICE}`,
    "iu",
  ),
  /\bquelles\s+donn[ée]es\s+(?:d[ée]tenez|poss[ée]dez|conservez|stockez|traitez)[-\s]vous\b(?!\s+(?:sur|pour)\s+(?:le|la|les|l['’]|ce|cet|cette)(?!\p{L}))/iu,
].map(unicodeWordBoundaries);

/** L'auteur parle pour lui, ou nous demande quelque chose. */
const AUTHOR_RE = unicodeWordBoundaries(
  /\b(?:je|me|moi|mon|ma|mes|nous|notre|nos|merci|veuillez)\b|\b[jm]['’]/iu,
);
/** Règlement européen sur les données, ou loi « Informatique et Libertés ». */
const DATA_LAW_RE = unicodeWordBoundaries(
  /\b(?:rgpd|gdpr|2016\/679|r[èe]glement\s+(?:\(\s*ue\s*\)|ue\b|europ[ée]en|g[ée]n[ée]ral)|informatique\s+et\s+libert[ée]s)/iu,
);
/** Autre texte ou pièce du dossier : la phrase parle de la vente, pas de nos fichiers. */
const SALE_DOCUMENT_RE = unicodeWordBoundaries(
  /\b(?:lois?|codes?(?!\s+postal)|cahiers?|d[ée]crets?|proc[èe]s[-\s]verba(?:l|ux)|pv|ordonnances?|arr[êe]t[ée]s?|jugements?|bail|baux|statuts|actes?\s+(?:de\s+vente|notari[ée]s?)|contrats?|diagnostics?|r[èe]glement\s+(?:de|du|d['’]))\b/iu,
);

const RIGHT_ARTICLE = String.raw`\b(?:articles?|art\.)\s*(?:1[5-9]|2[01])(?![\p{N}-])`;
const MY_DATA = String.raw`${MY}\s+(?!contact\b)${CONTACT_DATA}`;

/** Article du texte sur les données, nommé : la demande est certaine, quel que soit le reste de la phrase. */
const DATA_LAW_ARTICLE_RE = unicodeWordBoundaries(new RegExp(RIGHT_ARTICLE, "iu"));

/**
 * Demandes dont les mots servent aussi à parler de la vente : lues phrase par phrase, elles ne valent que si l'auteur y
 * parle pour lui (`AUTHOR_RE`) et si aucune pièce du dossier n'y est nommée (`SALE_DOCUMENT_RE`).
 */
const DATA_RIGHT_IN_CONTEXT_PATTERNS: RegExp[] = [
  // « En application de l'article 17, je… », « j'invoque l'article 15 ».
  new RegExp(
    String.raw`\b(?:application|titre|vertu|fond(?:ement|e|ons)|base|conform[ée]ment|appui\p{L}*|vu|visa|invoqu\p{L}*|valoir|exerc\p{L}*|pr[ée]va(?:u|l)\p{L}*)\b${WITHIN}${RIGHT_ARTICLE}`,
    "iu",
  ),
  // « Je souhaite que mon adresse soit corrigée », « nos coordonnées ont été obtenues sans nous ».
  new RegExp(
    String.raw`\b${MY_DATA}${WITHIN}\b(?:(?:soi(?:t|ent)|[êe]tre)\s+(?:enlev|rectifi|corrig|anonymis)\p{L}*|(?:a|ont)\s+[ée]t[ée]\s+(?:obten|collect|recueilli|r[ée]cup[ée]r|procur)\p{L}*)|\bvous\s+ayez\s+(?:eu\s+|obtenu\s+|trouv[ée]\s+)?${MY_DATA}`,
    "iu",
  ),
  // « Procéder à l'effacement des informations relatives à mon cabinet », « … de toutes les données enregistrées ».
  new RegExp(
    String.raw`\bproc[ée]d\p{L}*\s+[àa]\s+(?:l['’]effacement|la\s+(?:suppression|destruction|rectification|correction|limitation))\b[^.!?\n]{0,80}?\b(?:donn[ée]es\b(?!\s+d(?:u|es?|['’]))|${ABOUT_ME}|${ABOUT_MY_OFFICE})`,
    "iu",
  ),
  // Limitation : « je demande la limitation du traitement », « suspendez ce traitement », « limiter l'utilisation de mes… ».
  /\blimitation\s+d(?:u|e\s+(?:ce|votre|tout))\s+traitement\b(?!\s+d(?:u|es?\s+(?!mes|nos|donn)|['’]))/iu,
  /\b(?:limite[rz]|suspend(?:re|ez)|gele[rz]|restrei(?:ndre|gnez))\s+(?:le|ce|votre|tout)\s+traitement\b(?!\s+d(?:u|es?\s+(?!mes|nos|donn)|['’]))/iu,
  /\b(?:ce|votre)\s+traitement\s+(?:soit|(?:doit|devra|devrait)\s+[êe]tre)\s+(?:limit[ée]|suspendu|gel[ée])/iu,
  new RegExp(
    String.raw`\b(?:limit|suspen|gel|restrei|restrict)\p{L}*${WITHIN}\b(?:utilisation|usage|conservation|traitement)\s+(?:de|des)\s+${MY_DATA}|\b(?:utilisation|usage|conservation|traitement)\s+de\s+${MY_DATA}${WITHIN}\b(?:limit|suspen|gel[ée]|restrei)`,
    "iu",
  ),
].map(unicodeWordBoundaries);

/** « Quelle est la source de votre fichier ? », « la provenance de ces coordonnées » : la question suffit. */
const DATA_SOURCE_RE = unicodeWordBoundaries(
  /\b(?:source|origine|provenance)\s+de\s+(?:(?:votre|vos)\s+(?:fichiers?|bases?|listes?|donn[ée]es|adresses?|coordonn[ée]es)|(?:cette|ces)\s+(?:adresses?|coordonn[ée]es))\b/iu,
);

/**
 * Filet : les mots de la phrase, pas leur ordre. « À mon adresse » est un lieu d'envoi, pas une donnée à effacer.
 */
const MY_RECORD_RE = unicodeWordBoundaries(
  new RegExp(String.raw`(?<!\b[àa]\s+)\b(?:${MY_DATA}|${MY}\s+fiche\b)`, "iu"),
);
/** Mots de fin : avec mes données, ils suffisent. */
const END_OF_USE_RE = unicodeWordBoundaries(
  /\b(?:met\p{L}*\s+(?:fin|un\s+terme)|cess(?:er|ez|e|ation)|arr[êe]t(?:er|ez|e)|stopp?(?:er|ez)?|supprim\p{L}*|suppression|retir(?:er|ez|e|é|ée|és|ées)|retrait|effa[cç]\p{L}*|d[ée]trui\p{L}*|destruction|dispara[iî]\p{L}*|sort(?:ir|ez)|exploitation)\b/iu,
);
/** Mots d'usage et nos fichiers : une réponse ordinaire les emploie aussi, il faut une négation ou une question. */
const USE_RE = unicodeWordBoundaries(
  /\b(?:utilis|figur|appar[aâ]|conserv|stock|d[ée]ten|d[ée]tien)\p{L}*|\bgard(?:er|ez|ée?s?)\b|\bservir\s+de\b|\b(?:votre|vos)\s+(?:base|fichier|liste|registre|syst[èe]me|site|service|outil)s?\b/iu,
);
const NEGATION_OR_QUESTION_RE = unicodeWordBoundaries(
  /\bn(?:e\b|['’])|\b(?:pas|plus|sans|aucune?|pourquoi|comment|de\s+quel\s+droit)\b/iu,
);
/** « Vous pouvez », « n'hésitez pas à » : l'auteur autorise. */
const PERMISSION_RE = unicodeWordBoundaries(
  /\bvous\s+(?:pouvez|pourrez)\b|\bn['’]h[ée]sitez\s+(?:pas|surtout\s+pas)\b/giu,
);

/** « Mes coordonnées sont dans votre base, merci de les supprimer. » */
const ERASE_THEM_RE = unicodeWordBoundaries(
  /\b(?:les?|la)\s+(?:supprim|effac|d[ée]trui)\p{L}*|\bl['’]\s*(?:effac|[ôo]t)(?:er|ez)\b/iu,
);

/** Les mots se cherchent entre deux virgules : « le lot 2 est retiré, mes coordonnées suivent » n'en réunit pas. */
function asksToStopUsingMyData(sentence: string): boolean {
  if (!MY_RECORD_RE.test(sentence)) return false;
  if (ERASE_THEM_RE.test(sentence)) return true;
  return sentence.split(/[,;:]\s/u).some((clause) => {
    if (!MY_RECORD_RE.test(clause)) return false;
    const withoutPermission = clause.replace(PERMISSION_RE, " ");
    if (NEGATION_OR_QUESTION_RE.test(withoutPermission))
      return END_OF_USE_RE.test(clause) || USE_RE.test(clause);
    return withoutPermission === clause && END_OF_USE_RE.test(clause);
  });
}

/** Fin de phrase (pas « art. 15 »), paragraphe, ou ligne qui commence une autre phrase. */
const DATA_RIGHT_SENTENCE_BREAK_RE =
  /(?<=[.!?…])(?<![Aa]rt\.)\s+|\n\s*\n|\n(?=[^\p{L}\p{N}]*\p{Lu})/u;

/**
 * Le texte demande-t-il l'exercice d'un droit sur des données (accès, effacement, origine…) ? Dans le doute, oui : la
 * réponse part en relecture, aucune opposition n'est enregistrée.
 */
export function asksForDataRight(text: string): boolean {
  if (DATA_RIGHT_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return text.split(DATA_RIGHT_SENTENCE_BREAK_RE).some((part) => {
    const sentence = part.replace(/\s+/gu, " ");
    const namesDataLaw = DATA_LAW_RE.test(sentence);
    if (namesDataLaw && DATA_LAW_ARTICLE_RE.test(sentence)) return true;
    if (!namesDataLaw && SALE_DOCUMENT_RE.test(sentence)) return false;
    return (
      DATA_SOURCE_RE.test(sentence) ||
      asksToStopUsingMyData(sentence) ||
      (AUTHOR_RE.test(sentence) &&
        DATA_RIGHT_IN_CONTEXT_PATTERNS.some((pattern) => pattern.test(sentence)))
    );
  });
}

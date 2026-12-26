/**
 * Réponse « ordinaire » d'un avocat : des informations sur la vente et des politesses, rien d'autre. Module pur.
 *
 * Liste de ce qui est ADMIS, jamais de ce qui est interdit : chaque phrase est une politesse connue, une ligne de
 * signature, ou n'emploie que le vocabulaire fermé d'une information sur le bien. Une question, une demande, une
 * réserve ou une tournure imprévue contient toujours un mot absent d'ici, et la réponse n'est pas ordinaire. Ajouter un
 * mot l'admet dans toutes les phrases : aucun pronom (« je », « vous », « votre ») ni verbe de demande.
 */

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

/** Sans accents ni majuscules, comme les textes comparés. Une phrase d'information nomme au moins un de ces sujets. */
const TOPICS = words(`
  occupe occupes occupee occupees inoccupe inoccupee occupation occupant occupants libre libres vide vides loue louee
  loues louees locataire locataires bail loyer loyers surface surfaces superficie carrez terrain jardin piece pieces
  chambre chambres etage cave garage parking ascenseur visite visites mise cahier
  diagnostic diagnostics dpe descriptif photo photos photographies plan plans copropriete charges chauffage lot lots
`);

const FACT_WORDS = words(`
  le la les l un une deux trois quatre cinq six sept huit neuf dix des de du d au aux a et ou en y par pour sur dans avec
  il elle ils elles cet cette est sont sera seront aura auront lieu etait fixe fixee fixees prevue prevues
  compte comprend comporte dispose situe situee environ soit total totale annuel annuelle annuelles mensuel mensuels
  n ne pas non aucun aucune sans actuellement toujours entierement partiellement meuble meublee tout toute
  bien biens maison appartement immeuble logement local cuisine salle sejour bain bains eau wc
  dependance dependances cour balcon terrasse habitable habitables proprietaire proprietaires debiteur debitrice
  euros euro eur hors taxe taxes frais m2 ha ares h heure heures rdc rez chaussee premier premiere second seconde dernier
  lundi mardi mercredi jeudi vendredi samedi janvier fevrier mars avril mai juin juillet aout septembre octobre
  novembre decembre place commissaire justice huissier gaz electrique electricite collectif individuel
  ci joint joints jointe jointes copie dossier technique techniques proces verbal pv document documents
`);

/**
 * Expressions dont les mots, pris seuls, diraient autre chose. « Vente », « audience » et « prix » n'existent qu'ici : une
 * date d'audience peut annoncer un report, un prix de vente une vente conclue.
 */
const EXPRESSIONS: ReadonlyArray<[RegExp, string]> = [
  [/\bmise a prix\b/g, "mise"],
  [/\bcahier des (?:conditions de (?:la )?vente|charges)\b/g, "cahier"],
  [/\bsans droit ni titre\b/g, "libre"],
];

/** « Pas de cave » informe ; « la surface n'est pas de 90 m² » corrige, « pas de photo » peut être une consigne. */
const NEGATION = /\b(?:n|ne|pas|non|aucune?|sans)\b/;
const NOT_WITH_NEGATION =
  /\d|\b(?:mise|cahier|photos?|photographies|plans?|documents?|dossier|copie|pieces?|diagnostics?|dpe|descriptif|visites?)\b/;

const OUR_MESSAGE = "votre (?:message|demande|courriel|mail|e-mail|courrier)";
const GREETING =
  /^(?:(?:re)?bonjour|bonsoir|(?:chere?s? )?(?:madame|monsieur|mesdames|messieurs|maitre))(?: (?:madame|monsieur|mesdames|messieurs|maitre|et))*(?:\s*,\s*|$)/;
const LEAD = new RegExp(
  `^(?:(?:en reponse|suite|comme suite) a ${OUR_MESSAGE}\\s*,\\s*)?` +
    "(?:(?:je|nous) vous (?:confirm|inform|indiqu|precis)(?:e|ons) (?:que |qu')|(?:vous trouverez|veuillez trouver|(?:je|nous) vous (?:adress|transmett?|envo[iy]|join|joign)(?:e|s|ons)|je vous prie de trouver)(?=[ ,]))?",
);
const COURTESIES = [
  `(?:merci|je vous remercie|nous vous remercions)(?: beaucoup| bien)?(?: (?:de|pour) ${OUR_MESSAGE})?`,
  `(?:je fais|nous faisons) suite a ${OUR_MESSAGE}`,
  `(?:j'ai|nous avons) bien recu ${OUR_MESSAGE}`,
  "(?:tres |bien )?(?:cordialement|sincerement|respectueusement|courtoisement)(?: a vous)?",
  "(?:bien|sincerement) a vous",
  "votre bien devouee?",
  "(?:salutations|sentiments) (?:distinguee?s|devoues)",
  "bonne (?:journee|reception|soiree)",
  "(?:je reste|nous restons|restant) a votre (?:entiere )?disposition",
  "(?:je vous prie|nous vous prions|veuillez)(?: d'| de)? ?(?:agreer|croire|recevoir)(?:[ ,]+(?:maitre|madame|monsieur|messieurs|mesdames|l'expression|l'assurance|en|a|de|mes|nos|sentiments|salutations|les|plus|meilleurs|meilleures|respectueux|distingues|distinguees|devoues|cordiales))+",
  "envoye (?:de|depuis) mon (?:iphone|ipad|mobile|telephone|smartphone)",
].map((source) => new RegExp(`^${source}$`));

/** Coordonnées sous la signature. Le nom, lui, doit être celui du destinataire (`isSignature`). */
const CONTACT_LINES = [
  /^(?:tel|telephone|fax|telecopie|port|portable|mobile|standard)?[\s.:]*\+?\d[\d\s.()/-]{7,20}$/,
  /^(?:mail|e-mail|email|courriel)?\s*:?\s*[\w.+-]+@[\w.-]+$/,
  /^\d{1,4}(?: bis| ter)?,? (?:rue|avenue|boulevard|place|quai|cours|allee|impasse)(?: [a-z'-]+){1,5}$/,
  /^avocate?s? (?:a la cour|(?:au|aux) barreaux? (?:de |du |d'|des )[a-z'-]+)$/,
];
const SIGNATURE_WORDS = words(
  "me maitre m mme monsieur madame avocat avocate avocats associe associee associes cabinet scp selarl et",
);

const normalized = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/[‐‑–—]/g, "-")
    .replace(/[^\S\n]+/g, " ")
    .toLowerCase();

const wordsOf = (text: string): string[] => text.split(/[^a-z0-9]+/).filter(Boolean);

function isFact(sentence: string): boolean {
  // Autre caractère (« ? » compris), ou question par inversion (« est-il occupé »).
  if (/[^a-z0-9\s.,:;()'"/+€%°!-]|-(?:il|elle)s?\b/.test(sentence)) return false;
  const text = EXPRESSIONS.reduce((value, [from, to]) => value.replace(from, to), sentence);
  if (NEGATION.test(text) && NOT_WITH_NEGATION.test(text)) return false;
  const found = wordsOf(text);
  return (
    found.some((word) => TOPICS.has(word)) &&
    found.every(
      (word) =>
        TOPICS.has(word) ||
        FACT_WORDS.has(word) ||
        /^(?:\d+(?:m2|h\d*|er|e|eme)?|[tf]\d)$/.test(word),
    )
  );
}

/** Uniquement les mots du nom du destinataire et de sa profession : « Voir avec Me Beta » n'est pas une signature. */
function isSignature(line: string, names: ReadonlySet<string>): boolean {
  const found = wordsOf(line);
  return found.length > 0 && found.every((word) => SIGNATURE_WORDS.has(word) || names.has(word));
}

function isOrdinaryText(text: string, names: ReadonlySet<string>): boolean {
  const line = text.trim();
  if (!line || CONTACT_LINES.some((pattern) => pattern.test(line))) return true;
  return line.split(/(?<=[.!;])\s+/).every((part) => {
    const sentence = part
      .replace(/^[\s*•-]+|[\s.,;!]+$/g, "")
      .replace(GREETING, "")
      .trim();
    return (
      !sentence ||
      isSignature(sentence, names) ||
      COURTESIES.some((pattern) => pattern.test(sentence)) ||
      isFact(sentence.replace(LEAD, ""))
    );
  });
}

export function isOrdinaryReply(text: string, recipientName: string | null): boolean {
  const names = new Set(wordsOf(normalized(recipientName ?? "")));
  // Une phrase peut être coupée en fin de ligne : un paragraphe est lu ligne à ligne, sinon d'un seul tenant.
  return normalized(text)
    .split(/\n\s*\n/)
    .every(
      (paragraph) =>
        paragraph.split("\n").every((line) => isOrdinaryText(line, names)) ||
        isOrdinaryText(paragraph.replace(/\s*\n\s*/g, " "), names),
    );
}

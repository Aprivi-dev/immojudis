/**
 * Réponse « ordinaire » d'un avocat : des informations sur la vente et des politesses, rien d'autre. Module pur.
 *
 * Liste de ce qui est ADMIS, jamais de ce qui est interdit : chaque phrase ENTIÈRE a une forme connue (information sur le
 * bien, envoi de pièce, politesse, ligne de signature). Une question, une demande, une correction ou une tournure
 * imprévue n'a aucune de ces formes, et la réponse n'est pas ordinaire. « Vente », « audience » et « prix de vente »
 * n'en ont pas : une date d'audience peut annoncer un report, un prix de vente une vente conclue.
 */

/** Une phrase plus longue n'est pas une réponse simple ; borne aussi le coût des formes ci-dessous. */
const MAX_SENTENCE_CHARS = 400;

/** Formes comparées à un texte sans accents ni majuscules (`normalized`). */
const shape = (source: string): RegExp => new RegExp(`^(?:${source})$`);
const list = (item: string): string => `${item}(?:(?:, et|,| et) ${item})*`;

const NUMBER = "(?:\\d{1,3}(?:[ .]\\d{3})+|\\d+)(?:,\\d{1,2})?";
const EUROS = `${NUMBER} ?(?:€|euros?)`;
const SQUARE_METERS = `${NUMBER} ?m2`;
const COUNT = "(?:une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|\\d{1,2})";
const DAY =
  "(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi) )?(?:\\d{1,2}(?:er)? (?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?: \\d{4})?|\\d{1,2}/\\d{1,2}/\\d{4})";
const HOUR = "\\d{1,2} ?(?:h|heures?)(?: ?\\d{2})?";
const MOMENT = `${DAY}(?:,? (?:a ${HOUR}|de ${HOUR} a ${HOUR}|entre ${HOUR} et ${HOUR}))?`;

const PROPERTY =
  "(?:(?:le|la|l'|cet|cette) ?(?:bien|maison|appartement|immeuble|logement|local|pavillon|studio)|il|elle)";
const OCCUPANCY =
  "(?:(?:libre|vide)s?(?: (?:de toute|d')? ?occupation)?|inoccupee?s?|(?:occupe|loue)e?s?(?: sans droit ni titre| par (?:(?:un|une|le|la|les|des|son|sa) |l')(?:locataire|proprietaire|occupant|debiteur|debitrice)s?)?)";
const AMENITY = "(?:cour|garage|cave|balcon|terrasse|jardin|parking|dependance|ascenseur)s?";
const ROOM = `(?:${AMENITY}|(?:piece|chambre|lot|etage|cuisine|sejour)s?|salles? (?:de bains?|d'eau)|wc)`;
const FLOOR =
  "(?:rez-de-chaussee|rdc|(?:premier|second|deuxieme|troisieme|quatrieme|cinquieme|dernier|\\d{1,2}(?:er|e|eme)) etage)";
const PREDICATE = [
  `est (?:(?:actuellement|toujours|entierement) )?${OCCUPANCY}`,
  `est situee? au ${FLOOR}(?: (?:avec|sans) ascenseur)?`,
  `(?:compte|comprend|comporte) ${list(`${COUNT} ${ROOM}`)}`,
  `dispose (?:d'|de )${COUNT} ${ROOM}`,
].join("|");
const SURFACE =
  "(?:surface|superficie)(?: habitable| totale| carrez| du terrain| de la maison| de l'appartement)?";
const CARREZ = "(?: ?\\(?(?:loi )?carrez\\)?)?";
const DOCUMENT =
  "(?:(?:le|la|les|un|une|des|copie du|copie de la|copie des) |l'|copie de l')?(?:cahier des (?:conditions de (?:la )?vente|charges)|(?:proces-verbal|pv)(?: descriptif)?|descriptif|(?:dossier de )?diagnostics?(?: techniques?)?|dpe|bail|photos|photographies|plans?)";
const ATTACHED = "(?:ci-joints?|ci-jointes?|en pieces? jointes?)";

const OUR_MESSAGE = "votre (?:message|demande|courriel|mail|e-mail|courrier)";
const CONFIRMING = "(?:(?:je|nous) vous (?:confirm|inform|indiqu|precis)(?:e|ons) (?:que |qu'))?";
const SENDING =
  "(?:vous trouverez|veuillez trouver|(?:je|nous) vous (?:adress|transmet|transmett|envoi|envoy|join|joign)(?:e|s|ons)|je vous prie de trouver)";

const FACTS = [
  `${CONFIRMING}(?:${[
    `${PROPERTY} (?:${PREDICATE})(?:(?:, et|,| et) (?:${PREDICATE}))*`,
    `il n'y a (?:pas (?:de |d')|aucune? )${AMENITY}`,
    `(?:la|sa) ${SURFACE} est (?:de|d'environ) ${SQUARE_METERS}${CARREZ}`,
    `(?:le|son) loyer(?: mensuel| annuel)? est de ${EUROS}(?: par (?:mois|an))?(?: (?:hors|avec) charges)?`,
    `(?:la )?mise a prix est (?:de|fixee a) ${EUROS}`,
    `(?:la visite (?:aura lieu|est (?:prevue|fixee))|les visites (?:auront lieu|sont (?:prevues|fixees)))(?: sur place)? (?:le |au )?${MOMENT}`,
  ].join("|")})`,
  `occupation ?: ${OCCUPANCY}`,
  `${SURFACE} ?: ${SQUARE_METERS}${CARREZ}`,
  `(?:nombre de )?(?:pieces|chambres|lots) ?: \\d{1,2}`,
  `mise a prix ?: ${EUROS}`,
  `loyer(?: mensuel| annuel)? ?: ${EUROS}`,
  `visites? ?: ${MOMENT}`,
  // « Copie du bail » seul serait une demande : la pièce est jointe, et la phrase le dit.
  `(?:${SENDING},? )?(?:${ATTACHED},? ${list(DOCUMENT)}|${list(DOCUMENT)} ${ATTACHED})`,
].map(shape);

const GREETING =
  /^(?:(?:re)?bonjour|bonsoir|(?:chere?s? )?(?:madame|monsieur|mesdames|messieurs|maitre))(?: (?:madame|monsieur|mesdames|messieurs|maitre|et))*(?:\s*,\s*|$)/;
const REPLYING = new RegExp(`^(?:en reponse|suite|comme suite) a ${OUR_MESSAGE}\\s*,\\s*`);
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
].map(shape);

/** Coordonnées sous la signature. Une adresse postale a des mots libres : elle n'est pas admise. */
const CONTACT_LINES = [
  "(?:(?:tel|telephone|fax|telecopie|port|portable|mobile|standard)[ .:]*)?(?:0|\\+33 ?(?:\\(0\\) ?)?)[1-9](?:[ .-]?\\d{2}){4}",
  "avocate?s? (?:a la cour|(?:au|aux) barreaux? (?:de |du |d'|des )[a-z-]+)",
].map(shape);
const EMAIL_LABEL = /^(?:mail|e-mail|email|courriel) ?: ?/;
const SIGNATURE_WORDS = new Set(
  "me maitre m mme monsieur madame avocat avocate avocats associe associee associes cabinet scp selarl et".split(
    " ",
  ),
);

/** Tout autre caractère (« ? », autre écriture que latine) écarte la réponse entière, signature comprise. */
const UNEXPECTED_CHARACTER = /[^a-z0-9\s.,:;()'"/+€%°!@_*•-]/;

const normalized = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/[‐‑–—]/g, "-")
    .replace(/[^\S\n]+/g, " ")
    .toLowerCase();

const wordsOf = (text: string): string[] => text.split(/[^a-z0-9]+/).filter(Boolean);

export type ReplyRecipient = { name: string | null; email: string };
type Signature = { names: ReadonlySet<string>; email: string };

/** Uniquement le nom, la profession et l'adresse e-mail du destinataire : « Me Beta » n'est pas une signature. */
function isSignature(line: string, { names, email }: Signature): boolean {
  if (line.replace(EMAIL_LABEL, "") === email) return true;
  const found = wordsOf(line);
  return found.length > 0 && found.every((word) => SIGNATURE_WORDS.has(word) || names.has(word));
}

function isOrdinaryText(text: string, signature: Signature): boolean {
  // Avant la découpe en phrases : « Tél. : 01… » contient un point.
  if (CONTACT_LINES.some((pattern) => pattern.test(text.trim()))) return true;
  return text.split(/(?<=[.!;])\s+/).every((part) => {
    if (part.length > MAX_SENTENCE_CHARS) return false;
    const sentence = part
      .replace(/^[\s*•-]+/, "")
      .replace(/(?<![\s.,;!])[\s.,;!]+$/, "")
      .replace(GREETING, "")
      .replace(REPLYING, "");
    return (
      /^[\s.,;!]*$/.test(sentence) ||
      isSignature(sentence, signature) ||
      [...COURTESIES, ...FACTS].some((pattern) => pattern.test(sentence))
    );
  });
}

export function isOrdinaryReply(text: string, recipient: ReplyRecipient): boolean {
  const reply = normalized(text);
  if (UNEXPECTED_CHARACTER.test(reply)) return false;
  const signature = {
    names: new Set(wordsOf(normalized(recipient.name ?? ""))),
    email: recipient.email.trim().toLowerCase(),
  };
  // Une phrase peut être coupée en fin de ligne : un paragraphe est lu ligne à ligne, sinon d'un seul tenant. Un morceau
  // de phrase n'a jamais une forme admise : une négation coupée en deux ne passe dans aucun des deux cas.
  return reply
    .split(/\n\s*\n/)
    .every(
      (paragraph) =>
        paragraph.split("\n").every((line) => isOrdinaryText(line, signature)) ||
        isOrdinaryText(paragraph.replace(/\s*\n\s*/g, " "), signature),
    );
}

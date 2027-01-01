import { CLOSING_LINE_RE } from "@/lib/information-agent-inbound/legal-notice";

/**
 * Dates de visite annoncées sans ambiguïté par une réponse : une date et une heure (ou un horaire) pour chacune, sans
 * condition ni rendez-vous. MODULE PUR. Tout ce qui n'est pas exactement de cette forme, ou toute autre phrase de la
 * réponse qui peut la contredire, rend `null` : la visite reste alors une proposition à relire. Aucun mot du message n'est repris : la fiche affiche une phrase reconstruite.
 */

/** Forme enregistrée (`proposed_value.slots`), lue aussi par `app_private.information_agent_visit_slots`. */
const SLOT = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?:-(\d{2}:\d{2}))?$/;
const MAX_SLOTS = 6;
/** Sans année écrite : la prochaine fois que ce jour vient, à condition qu'il soit proche. */
const MAX_DAYS_WITHOUT_YEAR = 180;
const MAX_DAYS_AHEAD = 365;
const DAY_MS = 86_400_000;

const MONTHS =
  "janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre".split("|");
const WEEKDAYS = "dimanche|lundi|mardi|mercredi|jeudi|vendredi|samedi".split("|");

const WEEKDAY = `(?:(?<weekday>${WEEKDAYS.join("|")})\\s+)?(?:le\\s+)?`;
const DAY = `(?:(?<day>\\d{1,2})(?:er)?\\s+(?<month>${MONTHS.join("|")})(?:\\s+(?<year>\\d{4}))?|(?<numericDay>\\d{1,2})[/.](?<numericMonth>\\d{1,2})(?:[/.](?<numericYear>\\d{4}|\\d{2}))?)`;
const hour = (name: string) =>
  `(?<${name}Hour>\\d{1,2})\\s*(?:heures?|h|:)\\s*(?<${name}Minute>\\d{2})?`;
const HOURS = `(?:(?<opening>a|de|entre)\\s+)?${hour("start")}(?:\\s*(?<link>a|et|-)\\s*${hour("end")})?`;
/** « 14h », « à 14h », et les seules plages lues : « 14h à 15h », « 14h-15h », « de 14h à 15h », « entre 14h et 15h ». */
const HOUR_FORMS = new Set(["/", "a/", "/a", "/-", "de/a", "entre/et"]);
const ANNOUNCED_SLOT = new RegExp(
  `(?<![\\d/.:])\\b${WEEKDAY}${DAY}(?![\\d/.])\\s*[,:]?\\s*${HOURS}(?![\\d:])`,
  "g",
);

/** Mots qui entourent une date sans en changer le sens. Tout autre mot de la phrase renvoie à la relecture. */
const NEUTRAL_WORDS = new Set(
  (
    "visite visites date dates jour jours horaire horaires la le les l une un du de des d et puis ainsi que " +
    "est sont sera seront aura auront lieu se tiendra tiendront deroulera derouleront prevue prevues fixee fixees " +
    "organisee organisees programmee programmees proposee proposees possible possibles bien immeuble maison appartement " +
    "logement local terrain sur place bonjour maitre madame monsieur nous vous je informe informons confirme confirmons " +
    "indique indiquons voici suivante suivantes suivants au aux a"
  ).split(" "),
);

/** Entre deux créneaux, une énumération et rien d'autre : tout autre mot peut dire que l'un remplace l'autre. */
const ENUMERATION =
  /^\s*(?:,|(?:et|puis|ainsi que)\b)(?:[\s,]|\b(?:et|puis|ainsi que|le|les|du|de)\b)*$/;
/** Tient la place d'un créneau lu ; absent d'un texte reçu, dont les caractères de contrôle sont des espaces. */
const SLOT_MARK = "\u0001";

/** Formules de politesse : une phrase faite de ces seuls mots ne dit rien de la visite. */
const COURTESY_WORDS = new Set(
  (
    "bonjour bonsoir cher chere chers maitre maitres madame mesdames monsieur messieurs confrere je nous vous en reponse " +
    "suite fais faisons faisant a au de du des d la le l les et votre vos mon ma mes notre nos remercie remercions merci " +
    "pour message courriel mail email courrier demande interet voici ci dessous joint jointe information informations " +
    "renseignement renseignements complementaire complementaires tout toute tous toutes reste restons restant " +
    "disposition question questions dossier objet reference concernant bonne journee reception cordialement " +
    "cordiales salutations distinguees meilleures sinceres sentiments devoues expression veuillez agreer recevoir croire " +
    "trouver trouverez demandee demandees prie prions bien equipe immojudis"
  ).split(" "),
);
/** Mots en minuscules d'une signature, à côté des noms propres et des numéros : liaisons, puis adresse et fonction. */
const SIGNATURE_LINKS = new Set("au aux a la le les l de du des d et pour".split(" "));
const SIGNATURE_WORDS = new Set(
  (
    "avocat avocate avocats associe associee associes notaire notaires huissier commissaire commissaires justice " +
    "clerc secretariat assistante assistant juridique cabinet etude office selarl selas scp aarpi bp cs " +
    "barreau cour tribunal rue avenue boulevard place cours allee quai impasse chemin route bis ter cedex tel telephone " +
    "fax telecopie mobile portable port ligne directe standard site mail email courriel siret siren tva rcs"
  ).split(" "),
);
/** Une majuscule ne fait pas un nom propre : ligne qui parle d'une date, d'un état ou d'une consigne. */
const STATE_OR_INSTRUCTION = new RegExp(
  [
    "complet|supprim|erreur|errone|errat|rectif|corrig|correct|inexact|\\bfau(?:x|sse)\\b|obsolet|perim|caduc|expir",
    "\\bferme(?:e|s|es|ture)?\\b|absen|conges?\\b|vacances|indispo|suspen|remis|retir|retrait|termin|clotur|vendue?s?\\b",
    "refus|hostil|occupant|locataire|\\bgreve\\b|deced|maintenu|differe|attache|\\bavec\\b",
    "ajourn|repouss|radi(?:e|ation)|abandon|contest|chang|demenag|brouillon|\\bprojet\\b|plutot|impossible|finalement|defavorable",
    "telephone[rz]|\\bvoir\\b|rappel|attention|importan|urgen|\\bnotes?\\b|\\bnb\\b|nouve(?:au|l)|attente|\\bstop\\b",
    "\\bdates?\\b|horaire|\\bheures?\\b|\\blistes?\\b|veille|lendemain|demain|\\bdu \\d+ au\\b",
  ].join("|"),
);
const CONTACT_DETAILS =
  /\S+@\S+|(?:https?:\/\/|www\.)\S+|(?<!\d)(?:\+33[ .]?|0)\d(?:[ .]?\d{2}){4}(?!\d)/gi;
const HOURS_RANGE = String.raw`(?:de\s+)?\d{1,2}\s*h(?:\s*\d{2})?\s*(?:-|–|à)\s*\d{1,2}\s*h(?:\s*\d{2})?`;
/** Horaires d'un secrétariat, nommé juste avant : « du lundi au vendredi, 9 h - 12 h et 14 h - 17 h ». */
const OFFICE_HOURS = new RegExp(
  String.raw`(?<=(?<!\p{L})(?:secr[ée]tariat|standard|accueil|cabinet|[ée]tude|office)\s*[:,]?\s*)du lundi au (?:jeudi|vendredi|samedi)(?:\s*[,:]?\s*${HOURS_RANGE}(?:\s*(?:,|/|et)\s*${HOURS_RANGE})?)?(?![\p{L}\d])`,
  "giu",
);
/** Ligne qu'un téléphone ou une messagerie ajoute seul : rien d'autre ne doit y être écrit. */
const DEVICE_LINE = new RegExp(
  [
    "^[ \\t]*(?:",
    "(?:envoy[ée] (?:de|depuis|avec|[àa] partir de)|sent from) (?:mon |my |l['’]application )?",
    "(?:iphone|ipad|mobile(?: phone| device)?|phone|smartphone|t[ée]l[ée]phone(?: mobile| portable)?|portable|tablette",
    "|appareil(?: mobile)?(?: android| samsung)?|android(?: phone)?|(?:samsung )?galaxy",
    "|(?:yahoo )?mail(?: orange)?(?: (?:pour|for) windows)?|outlook(?: (?:pour|for) (?:ios|android))?)",
    "|(?:t[ée]l[ée]charger|obtenir|get) outlook (?:pour|for) (?:ios|android)",
    ")(?:[ \\t]*<\\S*)?[ \\t.]*$",
  ].join(""),
  "gimu",
);
const PROPER_NAME = /(?<!\p{L})\p{Lu}[\p{L}-]*/gu;

/** Civilité et nom propre : « Maître Exemple », « Mme Jeanne EXEMPLE ». */
const NAMED_PERSON =
  /(?<!\p{L})(?:[Mm]a[iî]tre|Me|Madame|Mme|Monsieur|M\.)[ \t]+\p{Lu}[\p{L}'’-]+(?:[ \t]+\p{Lu}[\p{L}'’-]+){0,2}/gu;

/** Ce qui rend une visite incertaine, où que ce soit dans la réponse. */
const CONDITION =
  /rendez[- ]?vous|\brdv\b|inscri|reserv|confirm(?:er|ation)|annul|report|decal|deplac|modifi|sauf|eventuel|sous condition|a condition|possibilite|provisoire|prevenir|prealable|appel(?:er|ez)|contact(?:er|ez)/;
const ANY_DAY = `\\d{1,2}(?:er)?\\s+(?:${MONTHS.join("|")})|\\b\\d{1,2}[/.]\\d{1,2}(?:[/.]\\d{2,4})?\\b`;
const ANY_MOMENT = new RegExp(
  `${ANY_DAY}|\\b\\d{1,2}\\s*(?:h\\b|heures?|:)|\\b\\d{1,2}h\\d{2}|\\b(?:${WEEKDAYS.join("|")})s?\\b`,
);
/** Autre évènement, qui a sa propre date, et les seuls mots admis autour d'elle. */
const DATED_TOPIC = /audience|adjudication|\bvente\b|encheres?\b/;
const DATED_TOPIC_WORDS =
  "audience adjudication vente enchere encheres tribunal judiciaire la le les l d de du des au a aux est sera aura lieu " +
  "se tiendra fixee prevue";
/** Autre sujet de la réponse, sans date. */
const OTHER_TOPIC = new RegExp(
  `${DATED_TOPIC.source}|\\bdpe\\b|diagnostic|mise a prix|surface|superficie|\\bpieces\\b|\\b(?:in)?occupee?s?\\b|\\blouee?s?\\b|\\blibres?\\b`,
);
/** Vocabulaire fermé d'un autre sujet : un mot absent d'ici peut dire un refus, un doute ou une condition. */
const OTHER_TOPIC_WORDS =
  `${DATED_TOPIC_WORDS} surface superficie habitable habitables carrez terrain m m2 environ piece pieces principales ` +
  "mise prix euro euros eur bien appartement maison immeuble logement local locaux libre libres occupe occupee occupes " +
  "occupees inoccupe inoccupee loue louee loues louees occupation toute proprietaire locataire cahier conditions charges " +
  "sont joint jointe jointes ci dessous veuillez trouver trouverez nous vous je informe informons que il s agit " +
  // « réalisé » au masculin seulement : une vente réalisée n'aura pas lieu.
  "dpe ges diagnostic diagnostics classe ete realise realises b c e f g " +
  "un une deux trois quatre cinq six et en par son sa comprend consultable greffe";
const DATED_TOPIC_VOCABULARY = new Set(DATED_TOPIC_WORDS.split(" "));
const OTHER_TOPIC_VOCABULARY = new Set(OTHER_TOPIC_WORDS.split(" "));
/** « Pour rappel, » : n'ajoute rien à la phrase, alors que « pour » seul peut restreindre la visite. */
const REMINDER = /\bpour (?:rappel|information|memoire)\b/g;
const NEGATION = /\b(?:ne|n|ni|non|pas|plus|aucune?|jamais|sans)\b/;
/** Ce qui rattache une phrase à une visite : elle en parle, en annonce une autre, l'empêche ou y met une condition. */
const TIED_TO_VISIT = new RegExp(
  [
    "visit|creneau|passage|acces|ouvert|montr|sur place|\\bven(?:ir|ez|ue)\\b",
    "\\bcelles?\\b|\\belles?\\b|\\bseconde?s?\\b|(?:deux|trois|quatr)iemes?|\\bautres?\\b|egalement|\\baussi\\b|\\bpuis\\b",
    "suspen|impossib|finalement|empech|renonc",
    "ecri(?:re|vez)|presente[rz]|signal|sur (?:simple )?demande|uniquement|seulement|exclusi|obligat|necessaire|imperati|autoris",
    "\\baccord\\b|\\bmunir?\\b|priere|\\bfaut\\b|\\bfaudra\\b|avant de\\b|merci d(?:e|)\\b(?! vo(?:tre|s)\\b)",
    "veuillez(?! (?:agreer|croire|recevoir|trouver)\\b)",
  ].join("|"),
);

function normalized(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[–—]/g, "-")
    .replace(/[’']/g, " ");
}

function isoDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** Jour civil (minuit UTC), ou null s'il n'existe pas. */
function civilDay(year: number, month: number, day: number): number | null {
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? time : null;
}

/** Heure ouvrable « HH:MM » : une visite à 3 h est une faute de lecture. */
function clock(hourText: string, minuteText: string | undefined): string | null {
  const [hours, minutes] = [Number(hourText), Number(minuteText ?? 0)];
  return hours >= 7 && hours <= 21 && minutes < 60
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`
    : null;
}

function readSlot(groups: Record<string, string | undefined>, received: number): string | null {
  const dayOfMonth = Number(groups.day ?? groups.numericDay);
  const month = groups.month ? MONTHS.indexOf(groups.month) + 1 : Number(groups.numericMonth);
  const writtenYear = groups.year ?? groups.numericYear;
  const receivedYear = new Date(received).getUTCFullYear();
  const years = writtenYear
    ? [writtenYear.length === 2 ? 2000 + Number(writtenYear) : Number(writtenYear)]
    : [receivedYear, receivedYear + 1];
  const day = years
    .map((year) => civilDay(year, month, dayOfMonth))
    .find((time): time is number => time !== null && time >= received);
  const limit = writtenYear ? MAX_DAYS_AHEAD : MAX_DAYS_WITHOUT_YEAR;
  if (day === undefined || day - received > limit * DAY_MS) return null;
  if (groups.weekday && WEEKDAYS[new Date(day).getUTCDay()] !== groups.weekday) return null;

  if (!HOUR_FORMS.has(`${groups.opening ?? ""}/${groups.link ?? ""}`)) return null;
  const start = clock(groups.startHour ?? "", groups.startMinute);
  const end = groups.endHour ? clock(groups.endHour, groups.endMinute) : undefined;
  if (!start || end === null || (end && end <= start)) return null;
  return `${isoDay(day)} ${start}${end ? `-${end}` : ""}`;
}

function wordsOf(text: string): string[] {
  return text.split(/[^a-z0-9]+/).filter(Boolean);
}

function isContradiction(sentence: string): boolean {
  return NEGATION.test(sentence) || TIED_TO_VISIT.test(sentence);
}

/** La phrase parle d'un autre sujet, sans un mot de plus ; datée, elle nomme son évènement avant sa seule date. */
function isOtherTopic(sentence: string): boolean {
  if (isContradiction(sentence)) return false;
  const moment = sentence.search(ANY_MOMENT);
  const vocabulary = moment < 0 ? OTHER_TOPIC_VOCABULARY : DATED_TOPIC_VOCABULARY;
  return (
    (moment < 0 ? OTHER_TOPIC.test(sentence) : DATED_TOPIC.test(sentence.slice(0, moment))) &&
    [...sentence.matchAll(new RegExp(ANY_DAY, "g"))].length <= 1 &&
    wordsOf(sentence.replace(REMINDER, " ").replace(new RegExp(ANY_MOMENT.source, "g"), " ")).every(
      (word) => /^\d+$/.test(word) || vocabulary.has(word),
    )
  );
}

/** Une phrase du corps que rien ne permet de mettre de côté peut contredire la visite. */
function isUnrelated(text: string): boolean {
  const sentence = normalized(text);
  const words = wordsOf(sentence);
  return (
    words.every((word) => COURTESY_WORDS.has(word)) ||
    words.every((word) => NEUTRAL_WORDS.has(word)) ||
    isOtherTopic(sentence)
  );
}

/**
 * Ligne de signature : des noms propres, des numéros et les mots d'une adresse ou d'une fonction. Toute en capitales, elle
 * doit porter un de ces mots ou un code postal : rien d'autre n'y distingue un nom d'une annonce.
 */
function isSignature(line: string): boolean {
  const text = normalized(line);
  if (isContradiction(text) || ANY_MOMENT.test(text) || STATE_OR_INSTRUCTION.test(text)) {
    return false;
  }
  const allCapitals = /\p{Lu}/u.test(line) && !/\p{Ll}/u.test(line);
  if (
    allCapitals &&
    !/\b\d{5}\b/.test(text) &&
    !wordsOf(text).some((word) => SIGNATURE_WORDS.has(word))
  ) {
    return false;
  }
  return wordsOf(normalized(line.replace(PROPER_NAME, " "))).every(
    (word) => /^\d/.test(word) || SIGNATURE_WORDS.has(word) || SIGNATURE_LINKS.has(word),
  );
}

function sentencesOf(text: string): string[] {
  return text
    .replace(DEVICE_LINE, " ")
    .replace(NAMED_PERSON, (person) =>
      // « Me Anne Remis » est un nom ; en capitales, « Me EXEMPLE ABSENT » dit peut-être un état.
      STATE_OR_INSTRUCTION.test(normalized((person.match(/\p{Lu}{2,}/gu) ?? []).join(" ")))
        ? person
        : "maitre",
    )
    .split(/[!?\n;]|\.(?!\d)/);
}

/**
 * Créneaux annoncés par la phrase de visite qui occupe `[start, end[` dans la réponse, ou `null`. Toutes les dates de la
 * réponse qui peuvent être des visites doivent être dans cette phrase, et chaque autre phrase doit être une formule de
 * politesse, un autre sujet ou la signature : sinon aucune n'est retenue. `belowReply` : ce qui suit le séparateur de
 * signature, où une annulation peut être écrite.
 */
export function readVisitAnnouncement(
  reply: string,
  [start, end]: [number, number],
  belowReply: string,
  receivedAt: string | null,
): string[] | null {
  const receivedTime = Date.parse(receivedAt ?? "");
  if (!Number.isFinite(receivedTime)) return null;
  const received = Date.parse(isoDay(receivedTime));
  if (CONDITION.test(normalized(`${reply}\n${belowReply}`))) return null;

  const sentenceStart =
    Math.max(...[".", "!", "?", "\n", ";"].map((mark) => reply.lastIndexOf(mark, start - 1))) + 1;
  const after = reply.slice(end);
  if (/^\s*\?/.test(after)) return null;
  const closing = CLOSING_LINE_RE.exec(after)?.index ?? after.length;
  const body = sentencesOf(`${reply.slice(0, sentenceStart)}\n${after.slice(0, closing)}`);
  const signature = sentencesOf(
    `${after.slice(closing)}\n${belowReply}`
      .replace(CONTACT_DETAILS, " ")
      .replace(OFFICE_HOURS, " "),
  );
  if (!body.every(isUnrelated)) return null;
  if (!signature.every((sentence) => isUnrelated(sentence) || isSignature(sentence))) return null;

  const slots: Array<string | null> = [];
  const rest = normalized(reply.slice(sentenceStart, end)).replace(ANNOUNCED_SLOT, (...match) => {
    slots.push(readSlot(match.at(-1) as Record<string, string | undefined>, received));
    return SLOT_MARK;
  });
  const between = rest.split(SLOT_MARK).slice(1, -1);
  if (!between.every((gap) => ENUMERATION.test(gap))) return null;
  if (!wordsOf(rest).every((word) => NEUTRAL_WORDS.has(word))) return null;
  const read = slots.filter((slot): slot is string => slot !== null);
  const unique = [...new Set(read)].sort();
  return read.length === slots.length && unique.length > 0 && unique.length <= MAX_SLOTS
    ? unique
    : null;
}

/** Créneaux enregistrés d'une visite, ou `null` s'il n'y en a pas ou si un seul est illisible. */
export function visitSlotsOf(proposedValue: unknown): string[] | null {
  const slots =
    proposedValue && typeof proposedValue === "object" && "slots" in proposedValue
      ? proposedValue.slots
      : null;
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > MAX_SLOTS) return null;
  return slots.every((slot) => {
    const [, day, start, end] = SLOT.exec(typeof slot === "string" ? slot : "") ?? [];
    return (
      day !== undefined &&
      [`${day}T${start}Z`, `${day}T${end ?? start}Z`].every(isRealMoment) &&
      (end === undefined || end > start)
    );
  })
    ? (slots as string[])
    : null;
}

function isRealMoment(iso: string): boolean {
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(iso.slice(0, -1));
}

/**
 * Dates de visite annoncées sans ambiguïté par une réponse : une date et une heure (ou un horaire) pour chacune, sans
 * condition ni rendez-vous. MODULE PUR. Tout ce qui n'est pas exactement de cette forme rend `null` : la visite reste
 * alors une proposition à relire. Aucun mot du message n'est repris : la fiche affiche une phrase reconstruite.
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
const HOURS = `(?:a\\s+|de\\s+|entre\\s+)?${hour("start")}(?:\\s*(?:a|et|-)\\s*${hour("end")})?`;
const ANNOUNCED_SLOT = new RegExp(
  `(?<![\\d/.:])\\b${WEEKDAY}${DAY}(?![\\d/.])\\s*[,:]?\\s*${HOURS}(?![\\d:])`,
  "g",
);

/** Mots qui entourent une date sans en changer le sens. Tout autre mot de la phrase renvoie à la relecture. */
const NEUTRAL_WORDS = new Set(
  (
    "visite visites date dates jour jours horaire horaires la le les l une un deux trois du de des d et puis ainsi que " +
    "est sont sera seront aura auront lieu se tiendra tiendront deroulera derouleront prevue prevues fixee fixees " +
    "organisee organisees programmee programmees proposee proposees possible possibles bien immeuble maison appartement " +
    "logement local terrain sur place bonjour maitre madame monsieur nous vous je informe informons confirme confirmons " +
    "indique indiquons voici suivante suivantes suivants aux a"
  ).split(" "),
);

/** Ce qui rend une visite incertaine, où que ce soit dans la réponse. */
const CONDITION =
  /rendez[- ]?vous|\brdv\b|inscri|reserv|confirm(?:er|ation)|annul|report|decal|deplac|modifi|sauf|eventuel|sous condition|a condition|possibilite|provisoire|prevenir|prealable|appel(?:er|ez)|contact(?:er|ez)/;
const ANY_MOMENT = new RegExp(
  `\\d{1,2}(?:er)?\\s+(?:${MONTHS.join("|")})|\\b\\d{1,2}[/.]\\d{1,2}\\b|\\b\\d{1,2}\\s*(?:h\\b|heures?|:)|\\b\\d{1,2}h\\d{2}|\\b(?:${WEEKDAYS.join("|")})s?\\b`,
);
/** Phrase qui parle d'autre chose que de la visite : sa date n'est pas une visite. */
const OTHER_TOPIC =
  /audience|adjudication|\bvente\b|encheres?\b|mise a prix|diagnostic|\bdpe\b|\bbail\b|jugement|cahier/;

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

  const start = clock(groups.startHour ?? "", groups.startMinute);
  const end = groups.endHour ? clock(groups.endHour, groups.endMinute) : undefined;
  if (!start || end === null || (end && end <= start)) return null;
  return `${isoDay(day)} ${start}${end ? `-${end}` : ""}`;
}

/**
 * Créneaux annoncés par la phrase de visite qui occupe `[start, end[` dans la réponse, ou `null`. Toutes les dates de la
 * réponse qui peuvent être des visites doivent être dans cette phrase : sinon aucune n'est retenue.
 */
export function readVisitAnnouncement(
  reply: string,
  [start, end]: [number, number],
  receivedAt: string | null,
): string[] | null {
  const receivedTime = Date.parse(receivedAt ?? "");
  if (!Number.isFinite(receivedTime)) return null;
  const received = Date.parse(isoDay(receivedTime));
  if (CONDITION.test(normalized(reply))) return null;

  const sentenceStart =
    Math.max(...[".", "!", "?", "\n", ";"].map((mark) => reply.lastIndexOf(mark, start - 1))) + 1;
  const outside = normalized(`${reply.slice(0, sentenceStart)}\n${reply.slice(end)}`)
    .split(/[!?\n;]|\.(?!\d)/)
    .filter((sentence) => sentence.includes("visite") || !OTHER_TOPIC.test(sentence));
  if (outside.some((sentence) => ANY_MOMENT.test(sentence))) return null;

  const slots: Array<string | null> = [];
  const rest = normalized(reply.slice(sentenceStart, end)).replace(ANNOUNCED_SLOT, (...match) => {
    slots.push(readSlot(match.at(-1) as Record<string, string | undefined>, received));
    return " ";
  });
  const words = rest.split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.every((word) => NEUTRAL_WORDS.has(word))) return null;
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

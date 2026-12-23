import { unicodeWordBoundaries } from "./unicode-boundaries";

const ORIENTATION = unicodeWordBoundaries(/\borientation\b/iu);
const ORIENTATION_HEARING = unicodeWordBoundaries(
  /\b(?:audience|jugement)\s+d['’]\s*orientation\b/giu,
);
/** « Audience d'orientation … du mardi 6 octobre », « jugement d'orientation du 3 mars » : le lien avec la date. */
const LINK_TO_DATE = unicodeWordBoundaries(
  /^(?:audience\s+d['’]\s*orientation\b(?<hearing>[^.;()]*?)(?:\b(?:du|(?<loose>le)|au)\b|(?<colon>:))|jugement\s+d['’]\s*orientation\b(?<judgment>[^.;(),:]*?)\b(?:du|(?:rendu|prononc[ée])\s+le)\b)\s*(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+)?$/iu,
);
const COURT_SUBJECT = unicodeWordBoundaries(
  /\ben\s+mati[èe]re\s+de\s+(?:vente|saisie)s?\s+immobili[èe]res?/giu,
);
/** Entre les deux, un autre événement : la date est la sienne. */
const OTHER_EVENT = unicodeWordBoundaries(
  /\bvente|\bvend|\badjudic|\badjug|\bench[èe]re|\bfix(?!ée\s*$)|\bordonn|\brenvo|\breport|\baudience|\bpass[ée]e?\b|\btenue?\b|\blieu\b|\d{4}/iu,
);
const SALE_EVENT = unicodeWordBoundaries(/\bvente|\bvend|\badjudic|\bench[èe]re/iu);
const THEN_ORIENTATION = unicodeWordBoundaries(
  /^\s*(?:à\s*\d{1,2}\s*h(?:eures)?\s*(?:\d{2})?\s*)?(?:\(\s*audience\s+d['’]\s*orientation\s*\)|devant\s+le\s+juge\s+de\s+l['’]\s*orientation\b)/iu,
);

/**
 * La date écrite en `start`-`end` est-elle celle de l'audience (ou du jugement) d'orientation ? Oui seulement si ces
 * mots la qualifient directement ; `doubt` si l'orientation est citée autour. Même règle que `orientation_verdict` du
 * worker Python (`information_agent_act_wording.py`), exemples communs dans `orientation_hearing_dates.json`.
 */
export function orientationVerdict(
  text: string,
  start: number,
  end: number,
): "orientation" | "doubt" | null {
  const before = text.slice(Math.max(0, start - 300), start);
  const last = [...before.matchAll(ORIENTATION_HEARING)].at(-1);
  const link = last ? LINK_TO_DATE.exec(before.slice(last.index)) : null;
  if (last && link) {
    const { judgment, hearing = "", loose, colon } = link.groups ?? {};
    const lead = lastSentence(before.slice(0, last.index));
    let around = "";
    if (judgment != null) {
      // Un jugement d'orientation fixe la vente : une vente nommée avant lui laisse le doute.
      around = lead;
    } else if (loose || colon || /[,:]/u.test(hearing)) {
      // « Vente après audience d'orientation, le 14 janvier » : seul « du » (ou « au ») relie directement la date à
      // l'audience ; après une virgule, un deux-points ou « le », une vente nommée dans la phrase laisse le doute.
      const follow = text.slice(end, end + 300).split(/[.;]\s/u)[0];
      around = `${lead} | ${follow}`.replace(COURT_SUBJECT, "");
    }
    const between = (judgment ?? hearing).replace(COURT_SUBJECT, "");
    if (!OTHER_EVENT.test(between) && !SALE_EVENT.test(around)) return "orientation";
  }
  if (THEN_ORIENTATION.test(text.slice(end)) && !SALE_EVENT.test(lastSentence(before))) {
    return "orientation";
  }
  return ORIENTATION.test(before) || ORIENTATION.test(text.slice(end, end + 80)) ? "doubt" : null;
}

function lastSentence(text: string): string {
  return text.split(/[.;]\s/u).at(-1) ?? "";
}

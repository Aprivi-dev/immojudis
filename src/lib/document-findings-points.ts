import { normalizeText } from "@/lib/analysis-text";
import { FINDING_SUBJECTS, type FindingSubject } from "@/lib/document-findings";
import { isFromListing, type StoredFinding } from "@/lib/document-findings-stored";
import type { DocumentReadingPoint } from "@/lib/document-reading";
import { dpeClassFromText } from "@/lib/dpe";

/**
 * Les points de la lecture des pièces à côté des sujets jugés. Un point ne dit pas son sujet : il se lit dans son
 * titre. Un titre qui nomme un sujet jugé reste s'il dit la même chose que le jugement, et part sinon ; pour un
 * sujet « à vérifier », tout titre qui tranche part. Dans le doute le point part : le jugement, cité, reste. Un
 * jugement sans citation (pièce annoncée, texte mal lu) n'écarte donc aucun point, ni une annonce qui dit seule que
 * le problème n'existe pas.
 */

const INSTALLATION_RESULT = "(?=.*(?:anomalie|danger|defaut|conform|vetust))";

/** Les mots d'un titre normalisé (`normalizeText`) qui parlent du sujet. Une simple description d'équipement n'en est pas. */
const SUBJECT_TITLES: Record<FindingSubject, RegExp> = {
  occupation: /\boccup|\blouee?s?\b|\blocataire|\blibres?\b|\bsquat/,
  peril: /\bperil\b|insalubr/,
  desordres: /desordre|fissur|humidite|infiltration|moisi|degrad/,
  amiante: /amiant/,
  plomb: /\bplomb\b/,
  termites: /termite|merule/,
  electricite: new RegExp(`${INSTALLATION_RESULT}.*electri`),
  gaz: new RegExp(`${INSTALLATION_RESULT}.*\\bgaz\\b`),
  assainissement: new RegExp(`${INSTALLATION_RESULT}.*assainissement`),
  dpe: /\bdpe\b|energ/,
  copropriete: /impaye|administrateur provisoire|procedure.*copro|copro.*procedure|travaux votes/,
  servitude: /servitude/,
  inondation: /inond|submersion/,
};

const FREE = /\blibres?\b|inoccup|\bvides?\b|\bvacant/;
const DENIED =
  /\baucune?s?\b|\babsence\b|\bpas (?:d|de|ete)\b|\bni\b|\bneant\b|\bnegatif|\bnon (?:detecte|repere|constate|releve|inond)|(?<!\bnon )(?<!\bnon-)\bconformes?\b|\bsans (?:amiante|plomb|termite|anomalie|desordre|servitude|impaye)|\bhors zone\b/;

/** Ce que le titre dit du sujet ; `null` quand il ne tranche pas (« DPE réalisé en 2024 »). */
function titleVerdict(subject: FindingSubject, title: string): "present" | "absent" | null {
  if (subject === "dpe") {
    const letter = dpeClassFromText(title.replace(/class[ée]e?/gi, "classe"));
    return letter && ("FG".includes(letter) ? "present" : "absent");
  }
  const words = normalizeText(title);
  return (subject === "occupation" ? FREE : DENIED).test(words) ? "absent" : "present";
}

/** Le même passage : même page, et l'une des citations contient l'autre. */
function quotesSamePassage(point: DocumentReadingPoint, { proofs }: StoredFinding): boolean {
  const cited = normalizeText(point.quote);
  return proofs.some(({ quote, page }) => {
    if (quote === null || page !== point.page) return false;
    const proof = normalizeText(quote);
    return proof.includes(cited) || cited.includes(proof);
  });
}

/** Vrai pour un jugement cité, sauf l'absence que seule l'annonce affirme : une pièce peut la démentir. */
const canRemovePoints = ({ state, proofs }: StoredFinding) =>
  state === "absent" ? !proofs.every(isFromListing) : proofs.length > 0;

/** Les points sans ceux qu'un jugement contredit ; `judged` : leur sujet a un jugement, qui passe devant en tête de fiche. */
export function pointsBesideFindings(
  points: readonly DocumentReadingPoint[],
  findings: readonly StoredFinding[],
): DocumentReadingPoint[] {
  return points.flatMap((read) => {
    const point = findings.some((finding) => quotesSamePassage(read, finding))
      ? { ...read, quotedAbove: true as const }
      : read;
    const title = normalizeText(point.title);
    const subjects = FINDING_SUBJECTS.filter((subject) => SUBJECT_TITLES[subject].test(title));
    const judged = findings.filter(
      (finding) => subjects.includes(finding.subject) && canRemovePoints(finding),
    );
    if (!judged.length) return [point];
    const contradicted = judged.some(({ subject, state }) => {
      const verdict = titleVerdict(subject, point.title);
      return verdict !== null && verdict !== state;
    });
    return contradicted ? [] : [{ ...point, judged: true as const }];
  });
}

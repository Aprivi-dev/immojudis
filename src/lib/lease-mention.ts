import { normalizeText, splitSentences } from "@/lib/analysis-text";
import type { DocumentFinding } from "@/lib/document-findings";
import type { DocumentReadingPoint } from "@/lib/document-reading";
import { knownDocumentTypeLabel } from "@/lib/format/documents";
import { occupancyClass } from "@/lib/occupancy-status";
import { isRiskAbout } from "@/lib/pipeline-risks";
import { riskEvidence } from "@/lib/risk-evidence";
import type { AuctionSale } from "@/lib/types";

/**
 * Un bail ou un locataire cité pour un bien annoncé libre. L'alerte met en doute l'annonce : elle n'est
 * écrite que pour une location affirmée au présent (`AFFIRMED`), jamais dans le doute (`DOUBTFUL`). Les
 * motifs de l'analyse d'occupation (`occupancy-reading.ts`) sont plus larges : elle confronte des
 * indices, elle ne contredit pas une annonce. Les motifs lisent un texte passé par `normalizeText`.
 */

/** « bail », avec sa sorte. Lu aussi par l'analyse d'occupation, comme `PREMISES`. */
export const LEASE = String.raw`bail(?:\s+(?:commercial|professionnel|d\s+habitation|mixte|rural|meuble))?`;
const RENTED = "louee?s?";
export const NOW = String.raw`(?:(?:actuellement|toujours|encore|deja|entierement|partiellement)\s+)`;
/** Ce que vend la vente. */
export const PREMISES =
  "(?:biens?|lots?|logements?|appartements?|maisons?|studios?|pavillons?|villas?|local|locaux|immeubles?|lieux)";
const PREMISES_OR_PRONOUN = `(?:${PREMISES}|il|elle|ils|elles)`;
/** Ce qui suit « loué » quand il ouvre la phrase : « loué à un tiers », « loué depuis 2019 ». */
const RENTED_DETAILS = String.raw`(?:suivant|selon|depuis|moyennant|en\s+vertu|par\s+bail|a\s+(?:une?|des)\b|\d)`;

const AFFIRMED = [
  // « le logement est loué », « l'appartement du 3e étage est actuellement loué »
  String.raw`\b${PREMISES_OR_PRONOUN}\b(?:\s+[^\s,;:]+){0,4}?\s+(?:est|sont)\s+${NOW}*${RENTED}\b`,
  // « appartement loué », « logements loués meublés », « bien vendu loué »
  String.raw`\b${PREMISES_OR_PRONOUN}\s+(?:(?:vendue?s?|meublee?s?)\s+)?${NOW}*${RENTED}\b`,
  String.raw`\b(?:actuellement|toujours|encore)\s+${RENTED}\b`,
  String.raw`\b${RENTED}\s+(?:meublee?s?|vides?|nue?s?)\b`,
  String.raw`\b${RENTED}\b.*\bmoyennant\s+(?:un\s+)?loyer\b`,
  String.raw`^${RENTED}\s*(?:$|${RENTED_DETAILS})`,
  // « occupé par un locataire », « locataires en place »
  String.raw`\boccupee?s?\s+par\s+(?:une?|des|les?|la|son|sa|ses)\s+locataires?\b`,
  String.raw`\blocataires?\s+(?:(?:est|sont)\s+)?${NOW}*en\s+place\b`,
  // « bail commercial en cours », « un bail a été consenti », « donné à bail »
  String.raw`\b${LEASE}\s+(?:est\s+)?${NOW}*en\s+cours\b`,
  String.raw`\bun\s+${LEASE}\s+a\s+ete\s+(?:consenti|conclu|signe)\b`,
  String.raw`\b(?:est|sont|actuellement)\s+donnee?s?\s+a\s+bail\b`,
].map((pattern) => new RegExp(pattern));

/** Bien libre ; « loué vide » ne le dit pas. */
const FREE = String.raw`libres?|inoccup\w+|vacante?s?|(?<!louee?s?\s)vides?`;

/** Négation. « n° 4 » et « plus de dix ans » ne nient rien. */
const DENIED = String.raw`ne|n(?!\s*[°\d])|pas|non|aucune?|sans|jamais|ni|faux|neant|plus(?!\s+(?:de|d)\s+(?:\w+\s+){1,3}(?:ans?|annees?|mois)\b)`;

/** Fin de la location : départ, congé, résiliation, reprise. */
const ENDED = String.raw`parti|(?:est|sont)\s+parti\w*|depart|quitt\w+|conge\w*|preavis|expuls\w+|evacu\w+|demenag\w+|sortie?s?|restitu\w+|rendue?s?|repris\w*|remise?\s+des\s+cles|deced\w+|expir\w+|resili\w+|echue?s?|termine\w*|pri(?:s|t)\s+fin|prend(?:ra)?\s+fin|caduc\w*|annul\w+|null?e?|nullite|liber\w+|puis|aujourd\s+hui|desormais`;

/** Location passée, ou constatée à un autre moment. */
const PAST = String.raw`anciens?|anciennes?|anciennement|precede\w+|auparavant|autrefois|jadis|naguere|derniere?s?|etai(?:t|ent)|avai(?:t|ent)|furent|fut|jusqu\w*|avant|lors|epoque|au\s+moment|a\s+la\s+date|au\s+jour|constat`;
/** Une année date la location d'un autre moment, sauf dans « depuis 2019 ». */
const DATED = String.raw`(?<!depuis\s(?:\w+\s){0,3})\b(?:19|20)\d\d\b`;

/** Hypothèse, futur, estimation, clause générale. */
const SUPPOSED = String.raw`pou(?:v|rr)\w+|peu(?:t|vent)|potentiel\w*|envisag\w+|eventuel\w*|estim\w+|possib\w+|probabl\w+|presum\w+|sembl\w+|apparemment|si|s\s+il|est\s+il|ser(?:a|ont|ait|aient)|aur(?:a|ont|ait|aient)|soi(?:t|ent)|futur\w*|prochain\w*|ulterieur\w*|destine\w*|ideal\w*|parfait\w*|propice|pour\s+(?:etre|son|sa|ses)|a\s+louer|en\s+vue|susceptib\w+|vocation|permet\w*|proj\w+|hypothe\w+|simul\w+|theorique\w*|valeur\s+locative|rentabilite|rendement|moyenne|investisseurs?|devra|doi(?:t|vent)|(?:en|au|le)\s+cas|lorsqu\w*|quand|afin|tout|toute|confirmer|verifier|preciser|ignor\w+|inconnu\w*|declar\w+|preemption|emphyteo\w+|bail\s+a\s+(?:construction|rehabilitation)|adjudicataire|acquereur|acheteur|marche|comme|exemple|une\s+fois|erreur|fictiv\w+|frauduleu\w+|ou|en\s+cours\s+de?`;

/** Annexe qui peut se vendre seule. */
export const ANNEX = String.raw`parkings?|garages?|box|stationnements?|emplacements?|caves?|celliers?`;
export const EQUIPMENT = String.raw`velos?|chaudieres?|compteurs?|cuves?|citernes?|ballons?|chauffe|climatis\w+|panneaux?|photovolt\w+|fibre|antennes?|adoucisseurs?|alarmes?|extincteurs?|vehicules?|mobilier|meubles\s+meublants|materiels?|equipements?|appareils?`;
/** Annexe ou équipement : sa location ne dit pas celle du bien vendu (lu aussi par l'analyse d'occupation). */
export const ANNEX_OR_EQUIPMENT = `${ANNEX}|${EQUIPMENT}`;

/** Autre objet que le bien vendu : annexe, voisin, équipement. */
const OTHER_OBJECT = String.raw`${ANNEX_OR_EQUIPMENT}|terrains?|parcelles?|jardins?|voisin\w*|mitoyen\w*|contigu\w*|attenant\w*|autres?|a\s+cote|en\s+face|dessus|dessous|une?\s+des|partie\s+en|gardien\w*|residence|copropriete|syndicat|quartier|secteur|commune|rue|rez\s+de\s+chaussee|operateurs?|telephonie|toitures?|toits?|facades?|installations?|cuisine|charges?`;

const DOUBTFUL = [
  ...[FREE, DENIED, ENDED, PAST, SUPPOSED, OTHER_OBJECT].map(
    (words) => String.raw`\b(?:${words})\b`,
  ),
  DATED,
  // Champ vide, question
  String.raw`(?::\s*0|\?)\s*$`,
].map((pattern) => new RegExp(pattern));

const isDoubtful = (text: string) => DOUBTFUL.some((pattern) => pattern.test(text));

/** La phrase qui suit celle du bail la dément : « Il a été résilié. », « Depuis, il est vacant. » */
const CONTRADICTED_NEXT = new RegExp(
  String.raw`\b(?:${FREE}|${ENDED}|${PAST}|n\s+(?:est|sont|y\s+a)\s+plus)\b`,
);

function sentences(text: string): string[] {
  return splitSentences(text)
    .map((sentence) =>
      normalizeText(sentence.replace(/[-–—/()«»"_]/g, " ")).replace(/[.;!,:]+$/, ""),
    )
    .filter(Boolean);
}

function affirmsLease(text: string | null | undefined): boolean {
  const all = sentences(text ?? "");
  return all.some(
    (sentence, index) =>
      AFFIRMED.some((pattern) => pattern.test(sentence)) &&
      !isDoubtful(sentence) &&
      !CONTRADICTED_NEXT.test(all[index + 1] ?? ""),
  );
}

/** Pièce nommée comme un bail, sauf « bail résilié », « bail emphytéotique », « bail du parking »… */
function isCurrentLeaseDocument({ label }: { label?: string | null }): boolean {
  const name = normalizeText((label ?? "").replace(/[_\-–—/.()]/g, " "));
  return new RegExp(String.raw`^(?:contrat\s+de\s+)?bail\b`).test(name) && !isDoubtful(name);
}

/** La pièce par son type, jamais par son libellé : un nom de fichier peut porter celui d'une personne. */
function documentSource(type: string | null | undefined, page?: number | null): string {
  const label = knownDocumentTypeLabel(type);
  const name = label ? `la pièce «\u00a0${label}\u00a0»` : "une pièce du dossier";
  return page == null ? name : `${name}, page ${page}`;
}

/**
 * Où un locataire ou un bail est cité alors que le bien est annoncé libre : « l’annonce », puis la première
 * pièce qui en parle. Vide pour toute autre occupation. La fiche dit la contradiction sans la trancher.
 */
export function leaseMentionSources(
  sale: AuctionSale,
  readingPoints: readonly DocumentReadingPoint[],
  findings: readonly DocumentFinding[] = [],
): string[] {
  if (occupancyClass(sale.occupancy_status) !== "vacant") return [];
  const point = readingPoints.find(
    ({ theme, quote }) => theme === "occupation" && affirmsLease(quote),
  );
  const found = findings
    .filter(({ subject }) => subject === "occupation")
    .flatMap(({ proofs }) => proofs)
    .find(({ quote, page }) => page !== null && affirmsLease(quote));
  const proof = (sale.risks ?? [])
    .filter((risk) => isRiskAbout(risk, "occupation"))
    .flatMap((risk) => riskEvidence(risk).proofs)
    .find(({ page, excerpt }) => page != null && affirmsLease(excerpt));
  const lease = (sale.documents_rich ?? []).find(isCurrentLeaseDocument);
  const cited =
    (point && documentSource(point.document?.documentType, point.page)) ??
    (found && documentSource(found.documentType, found.page)) ??
    (proof && documentSource(proof.documentType, proof.page)) ??
    (lease && documentSource(lease.type ?? lease.document_type));
  return [
    ...(affirmsLease(sale.source_description ?? sale.description) ? ["l’annonce"] : []),
    ...(cited ? [cited] : []),
  ];
}

/** « Un locataire ou un bail est pourtant cité dans l’annonce et dans la pièce « Bail / occupation ». » */
export function leaseMentionText(sources: readonly string[]): string {
  return `Un locataire ou un bail est pourtant cité dans ${sources.join(" et dans ")}.`;
}

/** Les références cadastrales citées qui n'ont pas donné de parcelle, et ce qu'on en dit : une phrase par raison. */
import { MAX_SEARCHED_PARCELS } from "@/lib/land-planning/helpers";
import { parcelName } from "@/lib/land-report-summary-ground";
import type { LandPlanningResult, LandReferenceNotFound } from "@/lib/land-report-types";

type Outcome = LandReferenceNotFound["outcome"];

const s = (names: string[]) => (names.length > 1 ? "s" : "");
const LIMIT =
  ["", "une", "deux", "trois", "quatre", "cinq", "six"][MAX_SEARCHED_PARCELS] ??
  MAX_SEARCHED_PARCELS;

/** Au-delà de quatre, les trois premières et le compte des autres. */
export function shortList(names: string[]): string {
  return names.length > 4
    ? `${names.slice(0, 3).join(", ")} et ${names.length - 3} autres`
    : names.join(", ");
}

/** Les références sans parcelle, par raison. */
export function missingReferences({
  references,
}: Pick<LandPlanningResult, "references">): Record<Outcome, string[]> {
  const names = (outcome: Outcome) =>
    (references.notFound ?? [])
      .filter((reference) => reference.outcome === outcome)
      .map(parcelName);
  return {
    absent: names("absent"),
    several: names("several"),
    unavailable: names("unavailable"),
    over_limit: names("over_limit"),
    address_unavailable: names("address_unavailable"),
    not_searched: names("not_searched"),
  };
}

/** Ce qui s'est passé. Une source en panne n'est pas ici : elle se lit dans « Non vérifié ». */
export function missingSentences(missing: Record<Outcome, string[]>): string[] {
  const { absent, not_searched: unsearched, over_limit: overLimit } = missing;
  return [
    ...(absent.length ? [`Non retrouvée${s(absent)} au cadastre : ${shortList(absent)}.`] : []),
    ...(unsearched.length
      ? [
          `Non cherchée${s(unsearched)} au cadastre, la commune ou la référence reste à préciser : ${shortList(unsearched)}.`,
        ]
      : []),
    ...(overLimit.length
      ? [
          `Nous ne cherchons que les ${LIMIT} premières références : ${shortList(overLimit)} non lue${s(overLimit)}.`,
        ]
      : []),
  ];
}

/** Référence sans préfixe qui existe plusieurs fois ; `where` : « auprès du notaire », « dans le cahier… ». */
export function ambiguousSentences(
  { several }: Record<Outcome, string[]>,
  where: string,
): string[] {
  if (!several.length) return [];
  const verb = several.length > 1 ? "désignent chacune" : "désigne";
  return [
    `${shortList(several)} ${verb} plusieurs parcelles de la commune : préfixe à vérifier ${where}.`,
  ];
}

/** Ce qu'une source en panne a empêché de lire, pour « Non vérifié ». */
export function unreadReferences(missing: Record<Outcome, string[]>): string[] {
  return [
    ...(missing.unavailable.length
      ? [`cadastre indisponible pour ${shortList(missing.unavailable)}`]
      : []),
    ...(missing.address_unavailable.length
      ? ["commune de la parcelle (recherche d’adresse indisponible)"]
      : []),
  ];
}

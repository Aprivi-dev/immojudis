/**
 * Domaine propre d'un cabinet d'avocat qui porte le nom du cabinet (`dupont-avocats.fr` pour « SELARL Dupont »).
 * MODULE PUR et SEULE définition : un avocat connu par un seul mot n'a aucune clé de personne, et son opposition ne se
 * retrouverait que par son adresse. Quand son domaine porte ce mot, il est identifié par ce domaine : il en porte la clé
 * d'opposition, même à une adresse nominative (`opposition-keys.ts`), et le pilote peut lui écrire
 * (`autopilotIdentityComplete`).
 */
import { isCnbBarName } from "@/lib/cnb-directory";
import { DEPARTMENT_REGIONS } from "@/lib/department-geography";
import { FRENCH_DEPARTMENTS } from "@/lib/departments";
import {
  INFORMATION_AGENT_GENERIC_LOCAL_PARTS,
  INFORMATION_AGENT_GENERIC_LOCAL_PARTS_ALONE,
  INFORMATION_AGENT_PUBLIC_SUFFIXES,
  isOperatorMailDomain,
  ownMailDomainOf,
} from "@/lib/information-agent/contact-structure";
import { isInformationAgentExcludedAddress } from "@/lib/information-agent/excluded-addresses";
import {
  mayBeLawyerRole,
  normalizeInformationAgentIdentityName,
} from "@/lib/information-agent/identity";
import { normalizeLawyerIdentity } from "@/lib/lawyer-bar";
import { distinctiveSourceNames } from "@/lib/source-names";

const MIN_NAME_LENGTH = 4;

/** Mots qu'un domaine accole au nom sans séparateur (`dupontavocats.fr`, `cabinetdupont.com`). LISTE FERMÉE. */
const GLUED_WORDS = "avocats?|associes|cabinet|maitre|selarl|selas|aarpi|scp";

/** Autre métier que l'avocat, même accolé au nom (`dupontimmo.fr`) : le domaine n'est pas celui d'un cabinet. LISTE FERMÉE. */
const OTHER_PROFESSION =
  /notaire|notari|huissier|commissaire|immo|mairie|syndic|agence|expert|geometre/;

const wordsOf = (names: readonly string[]) =>
  names.flatMap((name) => normalizeLawyerIdentity(name).split(" "));

/** Mots des régions et des départements. « Denis » (Seine-Saint-Denis) est d'abord un nom de personne. */
const AREA_WORDS: ReadonlySet<string> = new Set(
  wordsOf([
    ...DEPARTMENT_REGIONS.map((region) => region.name),
    ...FRENCH_DEPARTMENTS.map((department) => department.name),
    "Alsace Champagne Ardenne Languedoc Limousin Lorraine Midi Picardie Poitou Roussillon",
  ]).filter((word) => word !== "denis"),
);

/** Mots de nom de cabinet qui ne désignent personne en particulier. LISTE FERMÉE. */
const GENERIC_NAME_WORDS: ReadonlySet<string> = new Set([
  ...INFORMATION_AGENT_GENERIC_LOCAL_PARTS,
  ...INFORMATION_AGENT_GENERIC_LOCAL_PARTS_ALONE,
  ...wordsOf(distinctiveSourceNames()),
  "affaires",
  "affiches",
  "alliance",
  "atlantique",
  "avocate",
  "avocates",
  "barreau",
  "batonnier",
  "cessions",
  "conseil",
  "conseils",
  "defense",
  "droit",
  "droits",
  "europe",
  "expert",
  "experts",
  "france",
  "group",
  "groupe",
  "international",
  "judiciaire",
  "judiciaires",
  "juridique",
  "juridiques",
  "juris",
  "justitia",
  "legal",
  "mediterranee",
  "nord",
  "ordre",
  "ouest",
  "partenaires",
  "partner",
  "partners",
  "societe",
  "themis",
  "tribunal",
  "vente",
  "ventes",
]);

/** Libellé enregistré du domaine ; `null` pour un sous-domaine, dont le nom ne dit rien du domaine entier. */
function registeredLabelOf(domain: string): string | null {
  const [label, ...rest] = domain.split(".");
  const suffix = rest.join(".");
  return rest.length === 1 || INFORMATION_AGENT_PUBLIC_SUFFIXES.includes(suffix) ? label : null;
}

/** Le mot est-il un mot entier du libellé, ou le libellé fait de ce mot et de mots de la profession ? */
function labelCarriesWord(label: string, word: string): boolean {
  return (
    label.split("-").includes(word) ||
    new RegExp(`^(?:${GLUED_WORDS})?${word}(?:${GLUED_WORDS})?$`).test(label)
  );
}

/**
 * Domaine propre de l'adresse, si le destinataire est un avocat, ou si son rôle n'est pas établi (`mayBeLawyerRole`), que
 * son nom utile tient en un seul mot et que ce domaine porte ce mot ; `null` sinon. Jamais une messagerie grand public ou de profession, un domaine partagé, l'Ordre, un
 * barreau, un opérateur ou un autre métier ; jamais un mot générique, le nom d'une source, une région, un département ni
 * une ville (celles des barreaux et celle de la vente).
 */
export function lawyerFirmDomain({
  role,
  name,
  place,
  email,
}: {
  role: string | null | undefined;
  name: string | null | undefined;
  place: { bar: string | null; city: string | null };
  email: string;
}): string | null {
  if (!mayBeLawyerRole(role)) return null;
  const word = normalizeInformationAgentIdentityName(name);
  if (!/^[a-z]+$/.test(word) || word.length < MIN_NAME_LENGTH) return null;
  const domain = ownMailDomainOf(email);
  const label = domain ? registeredLabelOf(domain) : null;
  if (!domain || !label || !labelCarriesWord(label, word)) return null;
  const places = normalizeLawyerIdentity(`${place.bar ?? ""} ${place.city ?? ""}`).split(" ");
  return GENERIC_NAME_WORDS.has(word) ||
    AREA_WORDS.has(word) ||
    OTHER_PROFESSION.test(label) ||
    places.includes(word) ||
    isCnbBarName(word) ||
    isOperatorMailDomain(domain) ||
    isInformationAgentExcludedAddress(email)
    ? null
    : domain;
}

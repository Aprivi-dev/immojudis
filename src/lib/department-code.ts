import { FRENCH_DEPARTMENTS } from "@/lib/departments";
import { labelFingerprint } from "@/lib/label-fingerprint";

const CODE_BY_NAME = new Map(
  FRENCH_DEPARTMENTS.map(({ code, name }) => [labelFingerprint(name), code]),
);

/**
 * Code officiel d'un département à partir de la valeur stockée : le code
 * (« 33 », « 2A », « 971 ») en production, parfois le nom (« Gironde »).
 */
export function departmentCode(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  if (/^(\d{2,3}|2[AB])$/i.test(raw)) return raw.toUpperCase();
  // « département de la Gironde », « dept Gironde » : même préfixe que la recherche géographique.
  const name = labelFingerprint(raw)
    .replace(/^(?:departement|dept)\s+/, "")
    .replace(/^(?:du|de la|de l|des|de|d)\s+/, "");
  return CODE_BY_NAME.get(name) ?? null;
}

/**
 * Même département des deux côtés : le catalogue stocke le code (« 33 », « 2A ») mais parfois le nom
 * (« Gironde »), comme la recherche qui compare les codes. Un texte qui n'est pas un département
 * connu ne se compare que tel quel (sans tenir compte de la casse ni des accents).
 */
export function sameDepartment(
  saleDepartment: string | null | undefined,
  wantedDepartment: string,
): boolean {
  const wanted = departmentCode(wantedDepartment);
  const actual = departmentCode(saleDepartment);
  if (wanted && actual) return wanted === actual;
  return labelFingerprint(saleDepartment ?? "") === labelFingerprint(wantedDepartment);
}

/** Les départements d'aujourd'hui que désigne un code : « 20 » était la Corse, avant 2A et 2B. */
export function currentDepartments(code: string): string[] {
  return code === "20" ? ["2A", "2B"] : [code];
}

const DEPARTMENT_CODES = new Set(["20", ...FRENCH_DEPARTMENTS.map(({ code }) => code)]);

/** Le département des villes à arrondissements : « Paris (12) » est le 12e, « Marseille (13) » le département. */
const ARRONDISSEMENT_CITY_DEPARTMENTS: Readonly<Record<string, string>> = {
  paris: "75",
  lyon: "69",
  marseille: "13",
};

/**
 * « Saint-Denis (93) », « Lyon (Rhône) » : la ville, et le code du département écrit après elle entre
 * parenthèses. `department` vaut `null` et `city` reste telle quelle quand ce n'est pas un département
 * existant, ou quand la ville a des arrondissements et que ce n'est pas le sien.
 */
export function splitWrittenDepartment(text: string): { city: string; department: string | null } {
  const [, written, inParentheses] = /^(.*\S)\s*\(([^()]*)\)\s*$/.exec(text) ?? [];
  const department = departmentCode(inParentheses);
  const city = (written ?? "").trim();
  const own = ARRONDISSEMENT_CITY_DEPARTMENTS[labelFingerprint(city)];
  return department && DEPARTMENT_CODES.has(department) && (!own || own === department)
    ? { city, department }
    : { city: text, department: null };
}

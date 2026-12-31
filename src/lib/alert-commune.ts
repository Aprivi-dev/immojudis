import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { NotFoundError, ServiceUnavailableError } from "@/lib/api-errors";
import { normalizeCommuneName } from "@/lib/commune-names";
import { currentDepartments, departmentCode, splitWrittenDepartment } from "@/lib/department-code";
import { type CommuneLabel, postalCodeFits, readCommuneLabel } from "@/lib/same-commune";

export const alertCommuneInputSchema = z.object({
  city: z.string().trim().min(1).max(120),
  department: z.string().trim().max(60).optional(),
  postalCode: z
    .string()
    .regex(/^\d{5}$/)
    .optional(),
});

export type AlertCommune = {
  /** Nom officiel, avec l'arrondissement demandé : « Saint-Étienne », « Lyon 3e ». */
  city: string;
  /** Département, quand plusieurs communes portent ce nom et que la demande en désigne une. */
  department: string | null;
  /** À dire à la personne : l'alerte suit plusieurs communes de ce nom. */
  note: string | null;
};

/** Au-delà du plus grand nombre de communes françaises de même nom. */
const MAX_HOMONYMS = 100;

/** « Lyon (69) », « Lyon (Rhône) », « Saint-Denis La Réunion » : le nom et le département écrit après lui. */
function readWrittenDepartment(text: string): { place: string; department: string | null } {
  const { city, department } = splitWrittenDepartment(text);
  if (department) return { place: city, department };
  const normalized = normalizeCommuneName(text);
  const { name } = readCommuneLabel(text);
  const suffix = normalized.startsWith(`${name} `) ? normalized.slice(name.length + 1) : "";
  return { place: text, department: /\d/.test(suffix) ? null : departmentCode(suffix) };
}

/**
 * La commune que désigne un texte tapé pour une alerte : « Lyon », « 69003 Lyon », « Lyon (69) ».
 * Lève `NotFoundError` si aucune commune connue n'y répond (une alerte sur ce texte ne préviendrait
 * jamais), et `ServiceUnavailableError` si la liste des communes n'a pas pu être lue.
 */
export async function findAlertCommune(
  input: z.output<typeof alertCommuneInputSchema>,
): Promise<AlertCommune> {
  const { place, department } = readWrittenDepartment(input.city);
  const chosen = departmentCode(input.department);
  if (department && chosen && department !== chosen) {
    throw new NotFoundError(
      "le département écrit après la ville n’est pas celui du filtre « Département ». Gardez l’un des deux. Aucune alerte n’a été créée.",
    );
  }
  const label = readCommuneLabel(place);
  const { data, error } = await supabaseAdmin
    .from("reference_communes")
    .select("name,department_code,postal_codes")
    .eq("name_normalized", label.name)
    .limit(MAX_HOMONYMS);
  if (error) throw new ServiceUnavailableError("Commune list unavailable", { cause: error });

  const homonyms = data ?? [];
  const wanted = department ?? chosen;
  const postalCodes = [...label.postalCodes, ...(input.postalCode ? [input.postalCode] : [])];
  const communes = homonyms.filter(
    (commune) =>
      (!wanted || currentDepartments(wanted).includes(commune.department_code)) &&
      postalCodes.every((code) =>
        postalCodeFits(code, commune.department_code, commune.postal_codes.includes(code)),
      ),
  );
  if (!communes.length) {
    // Sans le texte tapé : ce message passe par les journaux. L'écran le rappelle lui-même.
    throw new NotFoundError(
      "nous ne reconnaissons pas cette commune. Indiquez une seule ville, un code postal ou un département, par exemple « Lyon », « 69003 » ou « Rhône ». Aucune alerte n’a été créée.",
    );
  }
  const [{ name, department_code }] = communes;
  const refusal = arrondissementRefusal(name, label);
  if (refusal) throw new NotFoundError(refusal);
  const followed = [...new Set(communes.map((commune) => commune.department_code))].sort();
  const [arrondissement] = label.arrondissements;
  return {
    city: arrondissement ? `${name} ${ordinal(arrondissement)}` : name,
    // Sans homonyme ailleurs, le nom suffit : une vente au département inconnu reste suivie.
    department: followed.length === 1 && homonyms.length > communes.length ? department_code : null,
    note: followed.length > 1 ? homonymsNote(name, followed) : null,
  };
}

/** Pourquoi une alerte ne peut pas suivre les arrondissements écrits ; `null` pour un seul, ou aucun. */
function arrondissementRefusal(
  name: string,
  { arrondissements, unknownArrondissements }: CommuneLabel,
): string | null {
  const example = `« ${name} ${ordinal(arrondissements[0] ?? 1)} »`;
  if (unknownArrondissements.length) {
    return `${name} n’a pas de ${ordinal(unknownArrondissements[0])} arrondissement. Indiquez un arrondissement qui existe, par exemple ${example}, ou « ${name} ». Aucune alerte n’a été créée.`;
  }
  if (arrondissements.length > 1) {
    return `une alerte suit un seul arrondissement ou toute la ville. Créez une alerte par arrondissement, par exemple ${example}, ou indiquez « ${name} ». Aucune alerte n’a été créée.`;
  }
  return null;
}

const MAX_NAMED_DEPARTMENTS = 8;

function homonymsNote(name: string, departments: string[]): string {
  const named = departments.slice(0, MAX_NAMED_DEPARTMENTS);
  const others = departments.length - named.length;
  const list = others
    ? `${named.join(", ")} et ${others} autre${others > 1 ? "s" : ""}`
    : `${named.slice(0, -1).join(", ")} et ${named.at(-1)}`;
  return `Plusieurs communes s’appellent ${name} : l’alerte les suit toutes (départements ${list}). Pour n’en suivre qu’une, supprimez cette alerte et recréez-la avec le département, par exemple « ${name} (${departments[0]}) ».`;
}

function ordinal(number: number): string {
  return number === 1 ? "1er" : `${number}e`;
}

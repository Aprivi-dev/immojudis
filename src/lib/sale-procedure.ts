// La procédure d'une vente est lue dans le navigateur (catalogue, fiches des comptes, favoris) : elle
// est validée ici à la main, sans zod, aux règles du schéma de référence `sale-procedure-schema.ts`
// (zod/mini, importé par les seuls tests). `sale-procedure-validation.test.ts` vérifie que les deux
// acceptent, refusent et rendent la même chose, et que le type `SaleProcedure` écrit ici est celui
// que le schéma déduit : toute règle changée ici se change là-bas. La fiche publique reçoit la
// procédure déjà lue par le serveur ; ses textes sont dans `sale-procedure-labels.ts`.
import { saleProcedureIsConfirmed } from "@/lib/sale-procedure-labels";
import type {
  AuctionSale,
  SaleLegalFramework,
  SaleVenueType,
  SaleVerificationStatus,
} from "@/lib/types";
import {
  cleanListingAddress,
  cleanOrganizerContact,
  cleanOrganizerName,
} from "./listing-data-cleanup";

export const SALE_VENUE_TYPES = ["tribunal", "notary", "state", "online", "unknown"] as const;
export const STATE_SALE_METHODS = [
  "adjudication",
  "appel_offres",
  "cession_amiable",
  "unknown",
] as const;
export const SALE_LEGAL_FRAMEWORKS = [
  "judicial_seizure",
  "judicial_partition",
  "insolvency",
  "voluntary_notarial",
  "state_sale",
  "unknown",
] as const;
export const SALE_VERIFICATION_STATUSES = [
  "verified",
  "cross_checked",
  "pending",
  "conflict",
] as const;
export const PARTICIPATION_MODES = ["in_person", "online", "hybrid", "unknown"] as const;

export type StateSaleMethod = (typeof STATE_SALE_METHODS)[number];
type VerificationStatus = (typeof SALE_VERIFICATION_STATUSES)[number];

// La procédure telle que la rend `parseSaleProcedure`. Chaque objet garde ses clés inconnues
// (`[key: string]: unknown`) ; une clé facultative (`?`) peut manquer.

/** Pièce de la vente (`case_sources`) ou texte réglementaire (`regulatory_sources`). */
export type SaleProcedureSource = {
  kind?: string;
  label?: string;
  source_name?: string;
  url?: string | null;
  checked_at?: string | null;
  document_type?: string | null;
  [key: string]: unknown;
};

type SaleProcedureFact = {
  key: string;
  value?: unknown;
  status: VerificationStatus;
  evidence: string[];
  source_url?: string | null;
  [key: string]: unknown;
};

export type SaleProcedure = {
  schema_version: "sale_procedure_v1";
  ruleset_version: string;
  venue_type: (typeof SALE_VENUE_TYPES)[number];
  state_sale_method: StateSaleMethod;
  legal_framework: (typeof SALE_LEGAL_FRAMEWORKS)[number];
  venue_name: string | null;
  venue_address: string | null;
  participation_mode: (typeof PARTICIPATION_MODES)[number];
  organizer_name: string | null;
  organizer_type: string;
  organizer_contact: string | null;
  eligible_bar: string | null;
  rules: {
    lawyer_required: boolean | null;
    lawyer_note: string;
    bid_method: string;
    guarantee: {
      amount_eur: number | null;
      rate_pct: number | null;
      minimum_eur: number | null;
      status: string;
      note: string;
      [key: string]: unknown;
    };
    financing_condition: boolean | null;
    cooling_off_period: boolean | null;
    payment_deadline_days: number | null;
    overbid: {
      allowed: boolean | null;
      minimum_increase_pct: number | null;
      window_days: number | null;
      note: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  verification: {
    status: VerificationStatus;
    verified_at: string | null;
    case_source_count: number;
    case_sources: SaleProcedureSource[];
    regulatory_sources: SaleProcedureSource[];
    facts: SaleProcedureFact[];
    issues: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

// Validateur écrit à la main. Chaque lecteur rend la valeur lue, ou `INVALID` pour un refus. Les
// règles suivent celles de zod 4 (`node_modules/zod/v4/core/schemas.js`) :
// - un objet est tout `object` non nul qui n'est pas un tableau ; le résultat est un objet neuf, les
//   clés connues dans l'ordre du schéma, puis les clés inconnues (`for…in`, sans `__proto__`) ;
// - une clé facultative absente n'apparaît pas dans le résultat ; présente avec `undefined`, elle y
//   reste ;
// - un nombre est fini ; un entier est un entier « sûr » (`Number.isSafeInteger`) ;
// - la liste par défaut (`evidence`) est neuve à chaque lecture.
// Chaque lecteur est typé par ce qu'il rend : le type du résultat de `readProcedure` est vérifié
// contre `SaleProcedure` par le compilateur.
const INVALID = Symbol("invalid");
type Reader<T> = (value: unknown) => T | typeof INVALID;
type Presence = "required" | "optional" | "always";
type Field<T, P extends Presence = Presence> = { presence: P; read: Reader<T> };

const required = <T>(read: Reader<T>): Field<T, "required"> => ({ presence: "required", read });
// `z.optional` : une clé absente est omise, `undefined` est accepté.
const optional = <T>(read: Reader<T>): Field<T | undefined, "optional"> => ({
  presence: "optional",
  read: (value) => (value === undefined ? undefined : read(value)),
});
// `z._default` ou `z.preprocess` : la clé est lue même absente, et toujours écrite.
const always = <T>(read: Reader<T>): Field<T, "always"> => ({ presence: "always", read });

const readString: Reader<string> = (value) => (typeof value === "string" ? value : INVALID);
const readBoolean: Reader<boolean> = (value) => (typeof value === "boolean" ? value : INVALID);
const readUnknown: Reader<unknown> = (value) => value;
const readNonNegativeNumber: Reader<number> = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : INVALID;
const readPositiveInteger: Reader<number> = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : INVALID;
const readNonNegativeInteger: Reader<number> = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : INVALID;
const readNullable =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value) =>
    value === null ? null : read(value);
const readOneOf =
  <const V extends string>(values: readonly V[]): Reader<V> =>
  (value) =>
    values.find((allowed) => allowed === value) ?? INVALID;
const readArray =
  <T>(read: Reader<T>): Reader<T[]> =>
  (value) => {
    if (!Array.isArray(value)) return INVALID;
    const output = new Array<T>(value.length);
    for (let index = 0; index < value.length; index += 1) {
      const item = read(value[index]);
      if (item === INVALID) return INVALID;
      output[index] = item;
    }
    return output;
  };

type FieldValue<F extends Field<unknown>> = Exclude<ReturnType<F["read"]>, typeof INVALID>;
/** Ce que rend `z.looseObject` : clés facultatives marquées `?`, clés inconnues conservées. */
type LooseObject<F extends Record<string, Field<unknown>>> = {
  [K in keyof F as F[K]["presence"] extends "optional" ? never : K]: FieldValue<F[K]>;
} & {
  [K in keyof F as F[K]["presence"] extends "optional" ? K : never]?: FieldValue<F[K]>;
} & { [key: string]: unknown };

// `z.looseObject` : les clés inconnues sont conservées.
const readLooseObject = <F extends Record<string, Field<unknown>>>(
  fields: F,
): Reader<LooseObject<F>> => {
  const known = new Set(Object.keys(fields));
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return INVALID;
    const input = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(fields)) {
      const present = key in input;
      if (!present && field.presence === "required") return INVALID;
      if (!present && field.presence === "optional") continue;
      const read = field.read(input[key]);
      if (read === INVALID) return INVALID;
      output[key] = read;
    }
    for (const key in input) {
      if (known.has(key) || key === "__proto__") continue;
      output[key] = input[key];
    }
    // Seule conversion d'un résultat : l'objet est écrit clé par clé, chaque clé déclarée par la
    // valeur qu'a rendue son lecteur, ce que le type ne peut pas suivre dans la boucle.
    return output as LooseObject<F>;
  };
};

const readVenueType = readOneOf(SALE_VENUE_TYPES);
const readStateSaleMethod = readOneOf(STATE_SALE_METHODS);
const readLegalFramework = readOneOf(SALE_LEGAL_FRAMEWORKS);
const readVerificationStatus = readOneOf(SALE_VERIFICATION_STATUSES);
const readNullableString = readNullable(readString);
const readNullableBoolean = readNullable(readBoolean);
const readNullableNumber = readNullable(readNonNegativeNumber);

const readSource = readLooseObject({
  kind: optional(readString),
  label: optional(readString),
  source_name: optional(readString),
  url: optional(readNullableString),
  checked_at: optional(readNullableString),
  document_type: optional(readNullableString),
});

const readFact = readLooseObject({
  key: required(readString),
  value: optional(readUnknown),
  status: required(readVerificationStatus),
  evidence: always((value) => (value === undefined ? [] : readArray(readString)(value))),
  source_url: optional(readNullableString),
});

const readProcedure = readLooseObject({
  schema_version: required(readOneOf(["sale_procedure_v1"])),
  ruleset_version: required((value) =>
    typeof value === "string" && value.length >= 1 ? value : INVALID,
  ),
  venue_type: required(readVenueType),
  state_sale_method: always((value) => readStateSaleMethod(value == null ? "unknown" : value)),
  legal_framework: required(readLegalFramework),
  venue_name: required(readNullableString),
  venue_address: required(readNullableString),
  participation_mode: required(readOneOf(PARTICIPATION_MODES)),
  organizer_name: required(readNullableString),
  organizer_type: required(readString),
  organizer_contact: required(readNullableString),
  eligible_bar: required(readNullableString),
  rules: required(
    readLooseObject({
      lawyer_required: required(readNullableBoolean),
      lawyer_note: required(readString),
      bid_method: required(readString),
      guarantee: required(
        readLooseObject({
          amount_eur: required(readNullableNumber),
          rate_pct: required(readNullableNumber),
          minimum_eur: required(readNullableNumber),
          status: required(readString),
          note: required(readString),
        }),
      ),
      financing_condition: required(readNullableBoolean),
      cooling_off_period: required(readNullableBoolean),
      payment_deadline_days: required(readNullable(readPositiveInteger)),
      overbid: required(
        readLooseObject({
          allowed: required(readNullableBoolean),
          minimum_increase_pct: required(readNullableNumber),
          window_days: required(readNullable(readPositiveInteger)),
          note: required(readString),
        }),
      ),
    }),
  ),
  verification: required(
    readLooseObject({
      status: required(readVerificationStatus),
      verified_at: required(readNullableString),
      case_source_count: required(readNonNegativeInteger),
      case_sources: required(readArray(readSource)),
      regulatory_sources: required(readArray(readSource)),
      facts: required(readArray(readFact)),
      issues: required(readArray(readString)),
    }),
  ),
});

/** La procédure lue et validée, ou `null` si elle ne suit pas le schéma `sale_procedure_v1`. */
export function parseSaleProcedure(value: unknown): SaleProcedure | null {
  const procedure = readProcedure(value);
  // Le lecteur ne rend une valeur que si toutes les règles du schéma sont tenues.
  return procedure === INVALID ? null : procedure;
}

export type SaleProcedurePresentation = {
  procedure: SaleProcedure | null;
  venueType: SaleVenueType;
  stateSaleMethod: StateSaleMethod;
  legalFramework: SaleLegalFramework;
  verificationStatus: SaleVerificationStatus;
  verifiedAt: string | null;
  venueName: string | null;
  venueAddress: string | null;
  organizerName: string | null;
  organizerContact: string | null;
  eligibleBar: string | null;
  participationMode: "in_person" | "online" | "hybrid" | "unknown";
  lawyerRequired: boolean | null;
  lawyerNote: string;
  guaranteeAmountEur: number | null;
  /** Le montant est lu pour cette vente (`guaranteeAmountReadFromSale`) ; faux : calculé ou absent. */
  guaranteeAmountFromSale: boolean;
  guaranteeRatePct: number | null;
  guaranteeMinimumEur: number | null;
  guaranteeNote: string;
  financingCondition: boolean | null;
  coolingOffPeriod: boolean | null;
  paymentDeadlineDays: number | null;
  overbidAllowed: boolean | null;
  overbidMinimumIncreasePct: number | null;
  overbidWindowDays: number | null;
  overbidNote: string;
  sources: SaleProcedureSource[];
  issues: string[];
};

export function getSaleProcedure(sale: AuctionSale): SaleProcedurePresentation {
  const procedure = parseSaleProcedure(embeddedProcedure(sale));
  const venueType =
    procedure?.venue_type ?? parseVenueType(sale.sale_venue_type) ?? legacyVenueType(sale);
  const legalFramework =
    procedure?.legal_framework ?? parseLegalFramework(sale.sale_legal_framework) ?? "unknown";
  const verificationStatus =
    procedure?.verification.status ??
    parseVerificationStatus(sale.sale_verification_status) ??
    "pending";
  const venueIsConfirmed = saleProcedureIsConfirmed({ verificationStatus });
  const rules = procedure?.rules;
  const organizerName =
    cleanOrganizerName(procedure?.organizer_name) ?? cleanOrganizerName(sale.lawyer_name);
  const organizerContact =
    cleanOrganizerContact(procedure?.organizer_contact) ??
    cleanOrganizerContact(sale.lawyer_contact);

  return {
    procedure,
    venueType,
    stateSaleMethod: procedure?.state_sale_method ?? "unknown",
    legalFramework,
    verificationStatus,
    verifiedAt: procedure?.verification.verified_at ?? null,
    venueName:
      procedure?.venue_name ??
      (venueType === "tribunal"
        ? (sale.tribunal_name ?? sale.tribunal)
        : venueType === "notary"
          ? cleanOrganizerName(sale.lawyer_name)
          : null),
    venueAddress: cleanListingAddress(procedure?.venue_address),
    organizerName,
    organizerContact,
    eligibleBar:
      procedure?.eligible_bar ?? (venueType === "tribunal" ? legacyEligibleBar(sale) : null),
    participationMode:
      procedure?.participation_mode ??
      (venueType === "online"
        ? "online"
        : venueType === "tribunal" && venueIsConfirmed
          ? "in_person"
          : "unknown"),
    lawyerRequired:
      rules?.lawyer_required ?? (venueType === "tribunal" && venueIsConfirmed ? true : null),
    lawyerNote:
      rules?.lawyer_note ??
      (venueType === "tribunal" && venueIsConfirmed
        ? "Les enchères sont portées par un avocat du barreau compétent. Cette règle doit encore être rapprochée des pièces de la vente."
        : "Les modalités de représentation doivent être confirmées dans les conditions de vente."),
    guaranteeAmountEur:
      rules?.guarantee.amount_eur ??
      (venueType === "tribunal" && venueIsConfirmed
        ? judicialGuarantee(sale.starting_price_eur)
        : null),
    guaranteeAmountFromSale: guaranteeAmountReadFromSale(rules?.guarantee) != null,
    guaranteeRatePct:
      rules?.guarantee.rate_pct ?? (venueType === "tribunal" && venueIsConfirmed ? 10 : null),
    guaranteeMinimumEur:
      rules?.guarantee.minimum_eur ?? (venueType === "tribunal" && venueIsConfirmed ? 3000 : null),
    guaranteeNote:
      rules?.guarantee.note ??
      "Le montant exact et le bénéficiaire doivent être confirmés dans les conditions de vente.",
    financingCondition: rules?.financing_condition ?? null,
    coolingOffPeriod: rules?.cooling_off_period ?? null,
    paymentDeadlineDays: rules?.payment_deadline_days ?? null,
    overbidAllowed: rules?.overbid.allowed ?? null,
    overbidMinimumIncreasePct: rules?.overbid.minimum_increase_pct ?? null,
    overbidWindowDays: rules?.overbid.window_days ?? null,
    overbidNote:
      rules?.overbid.note ?? "La faculté de surenchère doit être confirmée pour cette vente.",
    sources: procedure
      ? [...procedure.verification.case_sources, ...procedure.verification.regulatory_sources]
      : [],
    issues: procedure?.verification.issues ?? ["Qualification détaillée en cours de vérification."],
  };
}

/**
 * Le montant de la garantie lu pour cette vente (statut `case_verified`), ou `null`. Pour un
 * tribunal, le pipeline écrit aussi le minimum légal calculé sur la mise à prix (statut
 * `regulatory_verified`) : ce montant n'est pas lu.
 */
export function guaranteeAmountReadFromSale(
  guarantee: SaleProcedure["rules"]["guarantee"] | undefined,
): number | null {
  return guarantee?.status === "case_verified" ? guarantee.amount_eur : null;
}

/**
 * Ce que la fiche publique lit de la procédure : seuls ces champs sont envoyés au navigateur avec
 * l'aperçu (`SalePublicPreview`, `SalePublicChecks`, `SaleProcedureBadge`, `SalePublicSaleSteps`).
 */
export type SalePublicProcedure = Pick<
  SaleProcedurePresentation,
  "venueType" | "verificationStatus" | "legalFramework" | "lawyerRequired"
>;

/** Aperçu public d'une vente avec sa procédure déjà lue et validée. */
export type SalePublicPreviewData = { sale: AuctionSale; procedure: SalePublicProcedure };

/**
 * L'aperçu public, construit une seule fois là où la vente arrive : par le serveur pour la page qu'il
 * rend (`src/app/sales/[id]/page.tsx`), par le navigateur, chargé à la demande, quand il lit lui-même
 * l'aperçu. La fiche publique reçoit le résultat : son JavaScript ne charge pas ce module.
 */
export function salePublicPreview(sale: AuctionSale): SalePublicPreviewData {
  const { venueType, verificationStatus, legalFramework, lawyerRequired } = getSaleProcedure(sale);
  return { sale, procedure: { venueType, verificationStatus, legalFramework, lawyerRequired } };
}

export function saleIsTribunalVenue(sale: AuctionSale): boolean {
  return getSaleProcedure(sale).venueType === "tribunal";
}

/**
 * Tribunal statistics need both a confirmed venue and a court identifier that
 * can be resolved without guessing from the property's address or city.
 */
export function saleHasVerifiedTribunal(sale: AuctionSale): boolean {
  const procedure = getSaleProcedure(sale);
  if (procedure.venueType !== "tribunal" || !saleProcedureIsConfirmed(procedure)) {
    return false;
  }

  const qualityFlags = Array.isArray(sale.quality_flags)
    ? sale.quality_flags.filter((flag): flag is string => typeof flag === "string")
    : [];
  if (
    qualityFlags.some((flag) =>
      [
        "tribunal_competence_unverified",
        "tribunal_competence_unresolved",
        "tribunal_inconsistent",
      ].includes(flag),
    )
  ) {
    return false;
  }

  const hasVerifiedAssignmentFact = procedure.procedure?.verification.facts.some(
    (fact) =>
      fact.key === "competent_court" &&
      (fact.status === "verified" || fact.status === "cross_checked") &&
      Boolean(nonEmpty(fact.value)),
  );
  if (!hasVerifiedAssignmentFact) return false;

  const hasCourtConflict = (sale.source_conflicts ?? []).some((conflict) => {
    const field = conflict.field?.trim().toLocaleLowerCase("fr-FR");
    return Boolean(
      field &&
      [
        "tribunal",
        "tribunal_code",
        "tribunal_name",
        "tribunal_city",
        "sale_venue_type",
        "sale_procedure",
      ].includes(field),
    );
  });
  return !hasCourtConflict;
}

function embeddedProcedure(sale: AuctionSale): unknown {
  if (sale.sale_procedure) return sale.sale_procedure;
  const sourceBlocks = sale.source_blocks;
  if (sourceBlocks && typeof sourceBlocks === "object") {
    return sourceBlocks.sale_procedure;
  }
  return null;
}

function legacyVenueType(sale: AuctionSale): SaleVenueType {
  const source = `${sale.source_name ?? ""} ${sale.primary_source ?? ""}`.toLowerCase();
  if (source.includes("notaire")) return "notary";
  if (source.includes("cession") || source.includes("domanial")) return "state";
  if (sale.tribunal || sale.tribunal_code || sale.tribunal_name) return "tribunal";
  return "unknown";
}

function parseVenueType(value: unknown): SaleVenueType | null {
  const parsed = readVenueType(value);
  return parsed === INVALID ? null : parsed;
}

function parseLegalFramework(value: unknown): SaleLegalFramework | null {
  const parsed = readLegalFramework(value);
  return parsed === INVALID ? null : parsed;
}

function parseVerificationStatus(value: unknown): SaleVerificationStatus | null {
  const parsed = readVerificationStatus(value);
  return parsed === INVALID ? null : parsed;
}

function legacyEligibleBar(sale: AuctionSale): string | null {
  const city = sale.tribunal_city ?? sale.tribunal_name?.replace(/^TJ\s+/i, "") ?? null;
  return city ? `Barreau de ${city}` : null;
}

function judicialGuarantee(startingPrice: number | null): number | null {
  if (startingPrice == null || !Number.isFinite(startingPrice)) return null;
  return Math.max(3000, startingPrice * 0.1);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

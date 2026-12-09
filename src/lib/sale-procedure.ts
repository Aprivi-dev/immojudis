// zod/mini : `getSaleProcedure` lit la procédure dans le navigateur (fiches des comptes, favoris). Mêmes
// règles que l'écriture chaînée de zod, avec bien moins de code envoyé au navigateur. La fiche publique
// reçoit la procédure déjà lue par le serveur ; ses textes sont dans `sale-procedure-labels.ts`, sans zod.
import { z } from "zod/mini";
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

const venueTypeSchema = z.enum(["tribunal", "notary", "state", "online", "unknown"]);
const stateSaleMethodSchema = z.enum([
  "adjudication",
  "appel_offres",
  "cession_amiable",
  "unknown",
]);
const legalFrameworkSchema = z.enum([
  "judicial_seizure",
  "judicial_partition",
  "insolvency",
  "voluntary_notarial",
  "state_sale",
  "unknown",
]);
const verificationStatusSchema = z.enum(["verified", "cross_checked", "pending", "conflict"]);
// Nombre fini (zod 4 refuse déjà l'infini) et positif ou nul.
const nullableNumber = z.nullable(z.number().check(z.nonnegative()));

// Les objets « passthrough » de zod sont les `looseObject` de zod/mini : les clés inconnues sont
// conservées.
const sourceSchema = z.looseObject({
  kind: z.optional(z.string()),
  label: z.optional(z.string()),
  source_name: z.optional(z.string()),
  url: z.optional(z.nullable(z.string())),
  checked_at: z.optional(z.nullable(z.string())),
  document_type: z.optional(z.nullable(z.string())),
});

const factSchema = z.looseObject({
  key: z.string(),
  value: z.optional(z.unknown()),
  status: verificationStatusSchema,
  evidence: z._default(z.array(z.string()), []),
  source_url: z.optional(z.nullable(z.string())),
});

export const saleProcedureSchema = z.looseObject({
  schema_version: z.literal("sale_procedure_v1"),
  ruleset_version: z.string().check(z.minLength(1)),
  venue_type: venueTypeSchema,
  // `z.preprocess(fn, schema)` de zod est le tuyau `transform(fn)` puis `schema`.
  state_sale_method: z.pipe(
    z.transform((value: unknown) => (value == null ? "unknown" : value)),
    stateSaleMethodSchema,
  ),
  legal_framework: legalFrameworkSchema,
  venue_name: z.nullable(z.string()),
  venue_address: z.nullable(z.string()),
  participation_mode: z.enum(["in_person", "online", "hybrid", "unknown"]),
  organizer_name: z.nullable(z.string()),
  organizer_type: z.string(),
  organizer_contact: z.nullable(z.string()),
  eligible_bar: z.nullable(z.string()),
  rules: z.looseObject({
    lawyer_required: z.nullable(z.boolean()),
    lawyer_note: z.string(),
    bid_method: z.string(),
    guarantee: z.looseObject({
      amount_eur: nullableNumber,
      rate_pct: nullableNumber,
      minimum_eur: nullableNumber,
      status: z.string(),
      note: z.string(),
    }),
    financing_condition: z.nullable(z.boolean()),
    cooling_off_period: z.nullable(z.boolean()),
    payment_deadline_days: z.nullable(z.number().check(z.int(), z.positive())),
    overbid: z.looseObject({
      allowed: z.nullable(z.boolean()),
      minimum_increase_pct: nullableNumber,
      window_days: z.nullable(z.number().check(z.int(), z.positive())),
      note: z.string(),
    }),
  }),
  verification: z.looseObject({
    status: verificationStatusSchema,
    verified_at: z.nullable(z.string()),
    case_source_count: z.number().check(z.int(), z.nonnegative()),
    case_sources: z.array(sourceSchema),
    regulatory_sources: z.array(sourceSchema),
    facts: z.array(factSchema),
    issues: z.array(z.string()),
  }),
});

type SaleProcedure = z.infer<typeof saleProcedureSchema>;
type SaleProcedureSource = z.infer<typeof sourceSchema>;
type StateSaleMethod = z.infer<typeof stateSaleMethodSchema>;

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
  /** Le montant vient des règles lues pour cette vente ; faux : il est calculé par la règle du tribunal. */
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
  const embedded = embeddedProcedure(sale);
  const parsed = saleProcedureSchema.safeParse(embedded);
  const procedure = parsed.success ? parsed.data : null;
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
    guaranteeAmountFromSale: rules?.guarantee.amount_eur != null,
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
 * l'aperçu. La fiche publique reçoit le résultat : son JavaScript ne charge pas ce module (zod).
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
  const parsed = venueTypeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseLegalFramework(value: unknown): SaleLegalFramework | null {
  const parsed = legalFrameworkSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseVerificationStatus(value: unknown): SaleVerificationStatus | null {
  const parsed = verificationStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

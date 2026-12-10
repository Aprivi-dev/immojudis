// Schéma zod/mini de la procédure d'une vente : la référence des règles de lecture. Réservé au serveur
// et aux tests, il n'entre pas dans le JavaScript du navigateur : `getSaleProcedure`
// (`sale-procedure.ts`) lit la procédure avec un validateur écrit à la main aux mêmes règles, sans
// zod (environ 60 ko de moins sur /sales). `sale-procedure-validation.test.ts` vérifie que les deux
// acceptent, refusent et rendent la même chose : toute règle changée ici se change là-bas.
import { z } from "zod/mini";
import {
  PARTICIPATION_MODES,
  SALE_LEGAL_FRAMEWORKS,
  SALE_VENUE_TYPES,
  SALE_VERIFICATION_STATUSES,
  STATE_SALE_METHODS,
} from "./sale-procedure";

const venueTypeSchema = z.enum(SALE_VENUE_TYPES);
const stateSaleMethodSchema = z.enum(STATE_SALE_METHODS);
const legalFrameworkSchema = z.enum(SALE_LEGAL_FRAMEWORKS);
const verificationStatusSchema = z.enum(SALE_VERIFICATION_STATUSES);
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
  participation_mode: z.enum(PARTICIPATION_MODES),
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

export type SaleProcedure = z.infer<typeof saleProcedureSchema>;
export type SaleProcedureSource = z.infer<typeof sourceSchema>;
export type StateSaleMethod = z.infer<typeof stateSaleMethodSchema>;

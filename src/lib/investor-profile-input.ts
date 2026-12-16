import { z } from "zod";
import { EXCLUDED_POINTS } from "@/lib/excluded-points-list";
import {
  INVESTOR_DOWN_PAYMENT_MAX_EUR,
  INVESTOR_MARGIN_MAX_PCT,
  INVESTOR_STRATEGIES,
  INVESTOR_WORKS_PER_M2_MAX_EUR,
} from "@/lib/investor-profile";

/**
 * Corps de `PUT /api/investor-profile` (n° 93). Les hypothèses sont remplacées en entier : un champ absent
 * ou `null` est une valeur absente. Au moins une hypothèse est requise ; pour tout effacer, la personne
 * supprime son profil (`DELETE`). Mêmes bornes que les contraintes de la base. Les points à écarter
 * n'en font pas partie (`excludedPointsInputSchema`) : ce corps ne les modifie pas.
 */
export const investorProfileInputSchema = z
  .object({
    downPaymentEur: z
      .number()
      .finite()
      .min(0)
      .max(INVESTOR_DOWN_PAYMENT_MAX_EUR)
      .transform((value) => Math.round(value))
      .nullable()
      .optional(),
    targetMarginPct: z
      .number()
      .finite()
      .min(0)
      .max(INVESTOR_MARGIN_MAX_PCT)
      .transform((value) => Math.round(value * 100) / 100)
      .nullable()
      .optional(),
    worksPerM2Eur: z
      .number()
      .finite()
      .min(0)
      .max(INVESTOR_WORKS_PER_M2_MAX_EUR)
      .transform((value) => Math.round(value))
      .nullable()
      .optional(),
    strategy: z.enum(INVESTOR_STRATEGIES).nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.downPaymentEur != null ||
      value.targetMarginPct != null ||
      value.worksPerM2Eur != null ||
      value.strategy != null,
    { message: "Renseignez au moins une hypothèse, ou effacez votre profil." },
  );

export type InvestorProfileInput = z.input<typeof investorProfileInputSchema>;
export type InvestorProfilePayload = z.output<typeof investorProfileInputSchema>;

/**
 * Corps de `PATCH /api/investor-profile` : les points à écarter, remplacés en entier. `[]` les efface.
 * Une clé répétée compte une fois ; la liste est rendue dans l'ordre de `EXCLUDED_POINTS`.
 */
export const excludedPointsInputSchema = z
  .object({
    excludedPoints: z
      .array(z.enum(EXCLUDED_POINTS))
      .max(EXCLUDED_POINTS.length)
      .transform((points) => EXCLUDED_POINTS.filter((key) => points.includes(key))),
  })
  .strict();

export type ExcludedPointsInput = z.input<typeof excludedPointsInputSchema>;
export type ExcludedPointsPayload = z.output<typeof excludedPointsInputSchema>;

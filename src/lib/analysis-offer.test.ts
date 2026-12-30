import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANALYSIS_RECURRING_CURRENCY,
  ANALYSIS_RECURRING_INTERVAL,
  ANALYSIS_RECURRING_INTERVAL_COUNT,
  ANALYSIS_RECURRING_PRICE_CENTS,
  ANALYSIS_TRIAL_DAYS,
  DEFAULT_ANALYSIS_OFFER_LABEL,
  analysisOfferLabelAmountsCents,
  analysisOfferLabelMatchesPrice,
  analysisOfferLabelStatesTax,
  offersPageDescription,
  OFFERS_DESCRIPTION_MAX_LENGTH,
  resolveAnalysisOfferLabel,
} from "./analysis-offer";

describe("offersPageDescription", () => {
  it("states no price while the offer is closed", () => {
    const text = offersPageDescription({ open: false, label: "18 € TTC / mois" });
    expect(text).toContain("n’est pas encore ouverte à la souscription");
    expect(text).toContain("alertes quotidiennes");
    expect(text.length).toBeLessThanOrEqual(OFFERS_DESCRIPTION_MAX_LENGTH);
    expect(text).not.toContain("18");
  });

  it("quotes the label once open and stays within 160 characters", () => {
    const text = offersPageDescription({ open: true, label: "18 € TTC / mois" });
    expect(text).toContain("18 € TTC / mois");
    expect(text.length).toBeLessThanOrEqual(OFFERS_DESCRIPTION_MAX_LENGTH);
  });

  it("drops an over-long label instead of overflowing", () => {
    const text = offersPageDescription({ open: true, label: "x".repeat(200) });
    expect(text.length).toBeLessThanOrEqual(OFFERS_DESCRIPTION_MAX_LENGTH);
    expect(text).not.toContain("xxx");
  });
});

describe("approved Analyse offer", () => {
  it("keeps the local recurring contract at 18 EUR per month", () => {
    expect(ANALYSIS_RECURRING_PRICE_CENTS).toBe(1_800);
    expect(ANALYSIS_RECURRING_CURRENCY).toBe("eur");
    expect(ANALYSIS_RECURRING_INTERVAL).toBe("month");
    expect(ANALYSIS_RECURRING_INTERVAL_COUNT).toBe(1);
    expect(DEFAULT_ANALYSIS_OFFER_LABEL).toBe("18 € TTC / mois");
  });

  it("accepts only a public label that states the billed price", () => {
    for (const label of [
      DEFAULT_ANALYSIS_OFFER_LABEL,
      "18 € / mois",
      "18,00 € TTC par mois",
      "18 EUR / mois",
      "€18 / mois",
      "18 euros TTC / mois",
      "18 €/mois",
    ]) {
      expect(analysisOfferLabelMatchesPrice(label), label).toBe(true);
    }
    for (const label of [
      "39 € TTC / mois",
      "2,90 € / mois",
      "290 € / mois",
      "29,50 € / mois",
      "9 € puis 18 € / mois",
      "Sur devis",
      "mois",
    ]) {
      expect(analysisOfferLabelMatchesPrice(label), label).toBe(false);
    }
  });

  it("keeps the default label consistent with the billed price", () => {
    expect(analysisOfferLabelMatchesPrice(DEFAULT_ANALYSIS_OFFER_LABEL)).toBe(true);
    expect(analysisOfferLabelAmountsCents("1 290,50 €")).toEqual([129_050]);
    expect(ANALYSIS_RECURRING_PRICE_CENTS / 100).toBe(18);
  });

  it("falls back to the approved public label when no override is set", () => {
    expect(resolveAnalysisOfferLabel(null)).toBe("18 € TTC / mois");
    expect(resolveAnalysisOfferLabel("  ")).toBe("18 € TTC / mois");
    expect(resolveAnalysisOfferLabel("18,00 € TTC par mois")).toBe("18,00 € TTC par mois");
  });

  it("refuse un libellé sans « TTC » : le libellé approuvé s'affiche à la place", () => {
    expect(resolveAnalysisOfferLabel("18 € / mois")).toBe(DEFAULT_ANALYSIS_OFFER_LABEL);
    expect(resolveAnalysisOfferLabel("18 € HT / mois")).toBe(DEFAULT_ANALYSIS_OFFER_LABEL);
    expect(analysisOfferLabelStatesTax("18 € TTC / mois")).toBe(true);
    expect(analysisOfferLabelStatesTax("18\u00a0€ ttc / mois")).toBe(true);
    expect(analysisOfferLabelStatesTax("18 € / mois")).toBe(false);
    expect(analysisOfferLabelStatesTax("18 € ATTCH / mois")).toBe(false);
    expect(DEFAULT_ANALYSIS_OFFER_LABEL).toContain("TTC");
  });
});

describe("essai gratuit de l'inscription", () => {
  it("garde la durée de la constante égale à l'intervalle de la migration de l'essai", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261103100000_signup_trial_seven_days.sql"),
      "utf8",
    );
    const intervals = [...sql.matchAll(/email_confirmed_at\s*\+\s*interval\s+'(\d+) days'/g)];
    expect(intervals).toHaveLength(1);
    expect(Number(intervals[0][1])).toBe(ANALYSIS_TRIAL_DAYS);
  });
});

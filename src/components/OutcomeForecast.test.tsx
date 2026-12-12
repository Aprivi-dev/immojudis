// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatPrice } from "@/lib/format";
import { buildOutcomeGraphRefusal, type OutcomeGraphForecast } from "@/lib/outcome-graph";
import type { OutcomeGraphForecastQuery } from "@/hooks/use-outcome-graph-forecast";
import { OutcomeForecast } from "./OutcomeForecast";

describe("OutcomeForecast", () => {
  afterEach(cleanup);

  it("ne publie aucune rubrique lorsqu'aucune prévision vérifiée n'existe", () => {
    const forecast = buildOutcomeGraphRefusal(
      {
        saleId: "00000000-0000-4000-8000-000000000001",
        startingPriceCents: 10_000_000,
        marketValueCents: null,
      },
      "Aucune prévision vérifiée n'est disponible pour cette audience.",
    );
    const forecastQuery = {
      data: { forecast },
    } as unknown as OutcomeGraphForecastQuery;

    const { container } = render(<OutcomeForecast forecastQuery={forecastQuery} />);

    expect(container.innerHTML).toBe("");
    expect(screen.queryByText("Données en consolidation")).toBeNull();
  });

  describe("prévision prête (n° 25, n° 58)", () => {
    // Surenchère à 37 % et plafond à 42 % / 33 % : des valeurs qu'aucun déroulement n'affiche, pour
    // prouver qu'elles ne sont jamais rendues même si une réponse les porte encore.
    const forecast: OutcomeGraphForecast = {
      saleId: "00000000-0000-4000-8000-000000000001",
      roundId: "00000000-0000-4000-8000-000000000002",
      predictionId: "00000000-0000-4000-8000-000000000004",
      snapshotId: "00000000-0000-4000-8000-000000000005",
      status: "ready",
      generatedAt: "2026-07-29T12:00:00.000Z",
      horizon: "T-7",
      modelVersion: "outcome_cohort@1.0.0",
      cohort: {
        id: "00000000-0000-4000-8000-000000000003",
        label: "National · appartement · saisie immobilière",
        level: "national_property_type",
        periodStart: "2024-01-01T00:00:00.000Z",
        periodEnd: "2026-06-30T23:59:59.000Z",
      },
      marketValueCents: 17_200_000,
      startingPriceCents: 9_000_000,
      effectiveStartingPriceCents: 9_000_000,
      flow: {
        heldProbability: 0.88,
        postponedProbability: 0.08,
        cancelledOrNotRequestedProbability: 0.04,
        adjudicatedIfHeldProbability: 0.91,
        noBidIfHeldProbability: 0.09,
      },
      initialPrice: { p10Cents: 12_300_000, p50Cents: 14_600_000, p90Cents: 17_900_000 },
      surenchereProbability: 0.37,
      finalPrice: { p10Cents: 12_600_000, p50Cents: 15_100_000, p90Cents: 18_800_000 },
      ceiling: {
        amountCents: 15_100_000,
        finalPriceBelowOrEqualIfAdjudicatedProbability: 0.42,
        adjudicationAndFinalPriceBelowOrEqualProbability: 0.33,
      },
      pressure: null,
      confidence: { label: "moyen", score: 0.66, sampleSize: 47, tribunalSampleSize: 19 },
      delays: null,
      explanationFactors: [],
      limitations: ["Prévision statistique, pas une garantie de déroulement ni de prix."],
      refusalReason: null,
    };

    function renderReady(ready: OutcomeGraphForecast = forecast) {
      const forecastQuery = { data: { forecast: ready } } as unknown as OutcomeGraphForecastQuery;
      return render(<OutcomeForecast forecastQuery={forecastQuery} />);
    }

    const plain = (text: string | null) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");
    const price = (cents: number) => plain(formatPrice(cents / 100));
    const range = `(fourchette ${price(12_600_000)} – ${price(18_800_000)}, prix médian ${price(15_100_000)})`;

    it.each(["initialPrice", "finalPrice"] as const)(
      "ne publie rien si une prévision prête n'a pas de %s",
      (missing) => {
        const { container } = renderReady({ ...forecast, [missing]: null });
        expect(container.innerHTML).toBe("");
      },
    );

    it("chiffre les cinq probabilités de déroulement arrondies à 5 %", () => {
      const { container } = renderReady();
      const text = plain(container.textContent);
      // 88 % et 91 % deviennent « environ 90 % » : aucun pourcentage à l'unité.
      expect(text).not.toMatch(/\b88 %|\b91 %/);
      expect(text).toContain("environ 90 %");
      expect(text).toContain("environ 10 %");
      expect(text).toContain("environ 5 %");
      expect(text).toContain("Fourchette probable à 80 %");
    });

    it("ne chiffre aucune probabilité pour le plafond, ni courbe cumulée", () => {
      const { container } = renderReady();
      const text = plain(container.textContent);
      expect(text).not.toContain("Probabilité que le prix final");
      expect(text).not.toContain("Probabilité cumulée");
      expect(text).not.toContain("Probabilité combinée");
      expect(text).not.toContain("Arrondie à 5 % près");
      expect(text).not.toMatch(/\b(40|45|35|30) %/);
      expect(container.querySelector("svg polyline")).toBeNull();
      expect(text).toContain(
        "Aucune probabilité n’est affichée pour votre plafond : cette lecture n’a pas encore été " +
          "comparée au résultat réel d’un nombre suffisant d’audiences.",
      );
    });

    it("dit la surenchère non chiffrée", () => {
      const { container } = renderReady();
      const text = plain(container.textContent);
      expect(text).toContain(
        "Probabilité de surenchère : non chiffrée (pas encore vérifiée sur des audiences passées).",
      );
      expect(text).not.toMatch(/surenchère\s*(environ|au plus|au moins)/i);
    });

    it("met une espace insécable avant les deux-points", () => {
      const { container } = renderReady();
      expect(container.textContent).toContain("Probabilité de surenchère\u00a0: non chiffrée");
      expect(container.textContent).toContain("affichée pour votre plafond\u00a0: cette lecture");
    });

    it("situe par défaut le plafond au niveau du prix médian estimé", () => {
      const { container } = renderReady();
      expect((screen.getByLabelText("Votre plafond") as HTMLInputElement).value).toBe("151000");
      // Texte brut : espaces insécables de `formatPrice` comprises.
      expect(container.textContent).toContain(
        `Votre plafond de ${formatPrice(151_000)} se situe au niveau du prix médian estimé ` +
          `(fourchette ${formatPrice(126_000)} – ${formatPrice(188_000)}).`,
      );
    });

    it("situe le plafond dans la fourchette estimée, sans probabilité", () => {
      const { container } = renderReady();
      const input = screen.getByLabelText("Votre plafond");

      fireEvent.change(input, { target: { value: "140000" } });
      expect(plain(container.textContent)).toContain(
        `Votre plafond de ${price(14_000_000)} se situe entre le bas de la fourchette et le prix ` +
          `médian estimé ${range}.`,
      );

      fireEvent.change(input, { target: { value: "170000" } });
      expect(plain(container.textContent)).toContain(
        `Votre plafond de ${price(17_000_000)} se situe entre le prix médian estimé et le haut de ` +
          `la fourchette ${range}.`,
      );

      fireEvent.change(input, { target: { value: "400000" } });
      expect(plain(container.textContent)).toContain(
        `Votre plafond de ${price(40_000_000)} se situe au-dessus de la fourchette estimée ${range}.`,
      );

      fireEvent.change(input, { target: { value: "50000" } });
      const low = plain(container.textContent);
      expect(low).toContain(
        `Votre plafond de ${price(5_000_000)} se situe sous la fourchette estimée ${range}.`,
      );
      expect(low).not.toMatch(/vous pouvez enchérir/i);
    });

    it("demande un montant positif au lieu de situer une saisie négative", () => {
      const { container } = renderReady();
      const input = screen.getByLabelText("Votre plafond");

      fireEvent.change(input, { target: { value: "-5000" } });

      const text = plain(container.textContent);
      expect(text).toContain("Saisissez un montant positif.");
      expect(text).not.toContain("Votre plafond de");
      expect(input.getAttribute("aria-describedby")?.split(" ")).toContain("outcome-ceiling-error");
      expect(document.getElementById("outcome-ceiling-error")?.textContent).toBe(
        "Saisissez un montant positif.",
      );
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.queryByRole("alert")).toBeNull();

      fireEvent.change(input, { target: { value: "170000" } });
      expect(plain(container.textContent)).not.toContain("Saisissez un montant positif.");
      expect(input.getAttribute("aria-describedby")).toBe("outcome-ceiling-help");
      expect(input.hasAttribute("aria-invalid")).toBe(false);
    });

    it("place les repères sur une échelle en euros, la médiane n'est pas toujours au centre", () => {
      const { container } = renderReady();
      const markers = Array.from(container.querySelectorAll<HTMLElement>("span.absolute"))
        .map((node) => node.style.left)
        .filter((left) => left.endsWith("%"))
        .map((left) => Number.parseFloat(left));
      expect(markers.length).toBeGreaterThanOrEqual(6);
      const medianPositions = markers.filter((left) => Math.abs(left - 50) < 0.05);
      expect(medianPositions).toHaveLength(0);
      // Ni 5 % / 50 % / 95 % ni 28 % / 72 % codés en dur.
      expect(markers).not.toContain(5);
      expect(markers).not.toContain(95);
    });
  });
});

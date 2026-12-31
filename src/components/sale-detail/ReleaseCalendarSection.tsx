"use client";

import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { formatPrice } from "@/lib/format/numbers";
import { parseNumericInput } from "@/lib/parse-numeric-input";
import type { SaleAccessMode } from "@/lib/query-keys";
import { buildReleaseCalendar, formatReleaseDate, monthsBetween } from "@/lib/release-calendar";
import styles from "./DossierBlocks.module.css";
import { Fold } from "./SaleDetailLayout";
import { ClosedForSaleBlock } from "./UnlockCallToAction";

const TITLE = "Le calendrier de libération";

/**
 * « Le calendrier de libération » d'un bien vendu occupé : les étapes légales entre l'audience et la
 * libération, leurs dates, la trêve hivernale, et le coût de l'attente calculé avec le
 * montant mensuel que le compte saisit. Rien ne s'affiche pour un bien libre ou d'occupation inconnue.
 * Offre Analyse, ou vente débloquée ; pour les autres comptes, le bloc dit seulement qu'il est fermé.
 */
export function ReleaseCalendarSection({
  occupancyStatus,
  saleDate,
  seizure,
  access,
}: {
  occupancyStatus: string | null;
  saleDate: string | null;
  seizure: boolean;
  access: SaleAccessMode;
}) {
  const calendar = useMemo(
    () => buildReleaseCalendar({ occupancyStatus, saleDate, seizure }),
    [occupancyStatus, saleDate, seizure],
  );
  const [monthlyCost, setMonthlyCost] = useState("");
  const costId = useId();
  const { input, error } = useNumericDraft({
    kind: "amount",
    limits: { max: 100_000, unit: "€" },
    value: monthlyCost,
    onChange: setMonthlyCost,
  });
  if (!calendar) return null;

  if (access === "discovery") {
    return <ClosedForSaleBlock id="calendrier-liberation" title={TITLE} />;
  }

  const hearing = calendar.steps[0]?.date ?? null;
  const window = calendar.window;
  const figures =
    window && hearing
      ? [
          {
            label:
              "Première date possible d’une expulsion forcée, si vous payez le prix à l’échéance",
            date: window.earliest,
            months: monthsBetween(hearing, window.earliest),
          },
          {
            label: "Si l’occupant résiste : réponse du préfet attendue au plus tard le",
            date: window.prefectAnswerBy,
            months: monthsBetween(hearing, window.prefectAnswerBy),
          },
        ]
      : [];
  const monthly = parseNumericInput(monthlyCost) ?? 0;

  return (
    <Fold
      id="calendrier-liberation"
      title={TITLE}
      summary={
        window
          ? `Première date possible d’une expulsion forcée : ${formatReleaseDate(window.earliest)}`
          : calendar.situation === "rented"
            ? "En principe, le bail se poursuit avec vous"
            : "Aucune date calculable : les étapes prévues par la loi"
      }
    >
      <div className={styles.block}>
        <p>{calendar.headline}</p>

        {figures.length ? (
          <>
            <div className={styles.figures}>
              {figures.map((figure) => (
                <div key={figure.label}>
                  <p className={styles.figureLabel}>{figure.label}</p>
                  <p className={styles.figureValue}>{formatReleaseDate(figure.date)}</p>
                  <p className={styles.figureLabel}>
                    {figure.months} mois après l’audience
                    {monthly > 0 ? ` · ${formatPrice(Math.round(monthly * figure.months))}` : ""}
                  </p>
                </div>
              ))}
            </div>
            <p className={styles.note}>
              Aucune de ces dates n’est une date de libération. Si le préfet refuse le concours de
              la force publique, ou si le juge accorde des délais (un mois à un an, renouvelables),
              il n’y a plus de date calculable.
            </p>
            <div className={styles.form}>
              <label htmlFor={costId}>
                Votre coût mensuel pendant l’attente (crédit, charges, taxe foncière, assurance), en
                euros
              </label>
              <Input {...input} id={costId} maxLength={20} placeholder="Exemple : 900" />
              {error}
              <p className={styles.note} role="status">
                {monthly > 0
                  ? "Le coût de l’attente s’affiche sous chaque date : votre montant multiplié par le nombre de mois."
                  : "Saisissez un montant pour chiffrer l’attente. Il reste dans votre navigateur."}
              </p>
            </div>
          </>
        ) : null}

        <h4>Les étapes prévues par la loi</h4>
        <ol className={styles.steps}>
          {calendar.steps.map((step) => (
            <li key={step.title} className={styles.step}>
              <p className={styles.itemTitle}>{step.title}</p>
              {step.date ? (
                <p className={styles.stepWhen}>
                  {step.dateLabel ?? "Le"} {formatReleaseDate(step.date)}
                </p>
              ) : null}
              <p className={styles.itemDetail}>{step.detail}</p>
              {step.source ? (
                <p className={styles.source}>
                  <a href={step.source.url} target="_blank" rel="noopener noreferrer">
                    {step.source.label}
                  </a>
                </p>
              ) : null}
            </li>
          ))}
        </ol>

        <h4>Ce qui peut changer ce calendrier</h4>
        <ul className={styles.steps}>
          {calendar.cautions.map((caution) => (
            <li key={caution} className={styles.step}>
              <p className={styles.itemDetail}>{caution}</p>
            </li>
          ))}
        </ul>

        <p className={styles.note}>
          Calcul indicatif à partir de la date d’audience et de l’occupation annoncée, d’après notre
          lecture des textes, à confirmer avec votre avocat, pour un prix payé à l’échéance.
          Information générale : seuls un avocat ou un notaire peuvent vous conseiller. Ce sont des
          délais légaux, pas une prévision : le juge, le préfet et le cahier des conditions de vente
          décident du reste. Aucun barème officiel ne fixe le coût d’une expulsion ni l’indemnité
          d’occupation : demandez-les à votre avocat et à un commissaire de justice.
        </p>
      </div>
    </Fold>
  );
}

"use client";

import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { formatPrice } from "@/lib/format/numbers";
import type { SaleAccessMode } from "@/lib/query-keys";
import { buildReleaseCalendar, formatReleaseDate, monthsBetween } from "@/lib/release-calendar";
import styles from "./DossierInsights.module.css";
import { UnlockCallToAction } from "./UnlockCallToAction";

/**
 * « Le calendrier de libération » d'un bien vendu occupé : les étapes légales entre l'audience et la
 * libération, leurs dates, la trêve hivernale, et le coût de l'attente calculé avec le
 * montant mensuel que le compte saisit. Rien ne s'affiche pour un bien libre ou d'occupation inconnue.
 * Offre Analyse, ou vente débloquée ; les autres comptes voient ce que le bloc contient.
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
  if (!calendar) return null;

  if (access === "discovery") {
    return (
      <section
        id="calendrier-liberation"
        className={styles.card}
        aria-labelledby="release-calendar-title"
      >
        <h3 id="release-calendar-title">Le calendrier de libération</h3>
        <p className={styles.lead}>
          Ce bien est annoncé occupé. Les étapes légales avant d’en disposer, leurs dates calculées
          à partir de l’audience, l’effet de la trêve hivernale et le coût de l’attente : inclus
          dans l’offre Analyse ou en débloquant cette vente.
        </p>
        <UnlockCallToAction
          primaryClassName={styles.cta}
          secondaryClassName={`${styles.cta} ${styles.ctaSecondary}`}
          messageClassName={styles.lead}
        />
      </section>
    );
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
  const monthly = Number.parseFloat(monthlyCost.replace(/\s/g, "").replace(",", "."));
  const monthlyValid = Number.isFinite(monthly) && monthly > 0 && monthly <= 100_000;

  return (
    <section
      id="calendrier-liberation"
      className={styles.card}
      aria-labelledby="release-calendar-title"
    >
      <h3 id="release-calendar-title">Le calendrier de libération</h3>
      <p className={styles.lead}>{calendar.headline}</p>

      {figures.length ? (
        <>
          <div className={styles.figures}>
            {figures.map((figure) => (
              <div key={figure.label} className={styles.figure}>
                <p className={styles.figureLabel}>{figure.label}</p>
                <p className={styles.figureValue}>{formatReleaseDate(figure.date)}</p>
                <p className={styles.figureLabel}>
                  {figure.months} mois après l’audience
                  {monthlyValid ? ` · ${formatPrice(Math.round(monthly * figure.months))}` : ""}
                </p>
              </div>
            ))}
          </div>
          <p className={styles.note}>
            Aucune de ces dates n’est une date de libération. Si le préfet refuse le concours de la
            force publique, ou si le juge accorde des délais (un mois à un an, renouvelables), il
            n’y a plus de date calculable.
          </p>
          <div className={styles.form}>
            <label htmlFor={costId}>
              Votre coût mensuel pendant l’attente (crédit, charges, taxe foncière, assurance), en
              euros
            </label>
            <Input
              id={costId}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={monthlyCost}
              onChange={(event) => setMonthlyCost(event.target.value.slice(0, 12))}
              placeholder="Exemple : 900"
            />
            <p className={styles.note} role="status">
              {monthlyValid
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
                {step.dateNote ? ` ${step.dateNote}` : null}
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
        Calcul indicatif à partir de la date d’audience et de l’occupation annoncée, d’après les
        textes en vigueur au 4 décembre 2026, pour un prix payé à l’échéance. Information générale,
        pas un conseil juridique. Ce sont des délais légaux, pas une prévision : le juge, le préfet
        et le cahier des conditions de vente décident du reste. Aucun barème officiel ne fixe le
        coût d’une expulsion ni l’indemnité d’occupation : demandez-les à votre avocat et à un
        commissaire de justice.
      </p>
    </section>
  );
}

"use client";

import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { formatPrice } from "@/lib/format/numbers";
import type { SaleAccessMode } from "@/lib/query-keys";
import {
  buildReleaseCalendar,
  formatReleaseDate,
  monthsBetween,
  type ReleaseStep,
} from "@/lib/release-calendar";
import styles from "./DossierInsights.module.css";
import { foldedPart, LawFold, LawText, shownPart, useLawFolds } from "./LawFold";
import { ClosedForSale } from "./UnlockCallToAction";

/**
 * Une étape : son titre et sa date, puis la règle de la loi, son avertissement et sa source. Sur
 * téléphone, la règle et sa source se replient sous le titre et la date ; l'avertissement reste lu.
 */
function Step({ step }: { step: ReleaseStep }) {
  const folds = useLawFolds();
  const heading = (
    <>
      <span className={`block ${styles.itemTitle}`}>{step.title}</span>
      {step.date ? (
        <span className={`block ${styles.stepWhen}`}>
          {step.dateLabel ?? "Le"} {formatReleaseDate(step.date)}
        </span>
      ) : null}
    </>
  );
  const folded = folds ? foldedPart(step) : null;
  const shown = folded ? shownPart(step) : step;
  return (
    <>
      {folded ? (
        <LawFold summary={heading}>
          <LawText rule={folded} />
        </LawFold>
      ) : (
        heading
      )}
      {shown ? <LawText rule={shown} /> : null}
    </>
  );
}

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
          <ClosedForSale describedBy="release-calendar-title" />
        </p>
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
            <Step step={step} />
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
        Information générale : seul un avocat peut vous conseiller. Ce sont des délais légaux, pas
        une prévision : le juge, le préfet et le cahier des conditions de vente décident du reste.
        Aucun barème officiel ne fixe le coût d’une expulsion ni l’indemnité d’occupation :
        demandez-les à votre avocat et à un commissaire de justice.
      </p>
    </section>
  );
}

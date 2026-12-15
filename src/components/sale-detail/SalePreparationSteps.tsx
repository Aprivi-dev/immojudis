import Link from "next/link";
import type { ReactNode } from "react";
import Check from "lucide-react/dist/esm/icons/check.js";
import { Terme } from "@/components/ceiling/Terme";
import {
  SALE_DETAIL_PIECES_HREF,
  VISIT_CHECKLIST_HREF,
} from "@/components/sale-detail/sale-detail-anchors";
import { reportVisitChecklistOpened } from "@/components/sale-detail/visit-checklist-event";
import {
  BID_CEILING_SAVED_TEXT,
  PREPARATION_STEP_KEYS,
  savedBidCeiling,
  type FavoriteDossier,
  type PreparationStepKey,
  type PreparationStepsDone,
} from "@/lib/favorite-dossier-shared";
import { guaranteeOrigin, saleGuarantee } from "@/lib/auction-cost-analysis";
import { formatDayMonth, formatPrice, lowerFirst } from "@/lib/format";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  paymentDeadlineDelay,
  paymentDeadlineLabel,
  preparationStepsTitle,
  saleProcedureIsConfirmed,
} from "@/lib/sale-procedure-labels";
import { SALE_TIME_CONFLICT_NOTE, saleKeyFacts, visitToPrepare } from "@/lib/sale-key-facts";
import { saleHearingTime } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";
import { VISIT_CHECKLIST_TITLE } from "@/lib/visit-checks";
import styles from "./SaleOverview.module.css";
import type { OverviewAction } from "./SaleListing";

/**
 * Une ligne de la liste. Une ligne liée n'a qu'un titre en texte : un `Terme` (un bouton) ne peut pas
 * être dans un lien.
 */
export type PreparationStep = {
  /** Une étape de `PREPARATION_STEP_KEYS` se coche quand la liste a des cases. */
  id: PreparationStepKey | "plafond" | "organisateur" | "audience" | "surenchere" | "paiement";
  when: string;
  detail?: ReactNode;
  keyStep?: boolean;
} & (
  | {
      /** Le bloc de la fiche qui aide à franchir l'étape. */
      href: string;
      title: string;
      /** Le titre de la barre du bas quand le complet n'y tient pas à 320 px ; la liste garde le complet. */
      shortTitle?: string;
    }
  | { href?: undefined; title: ReactNode }
);

const ORGANIZER_STEP_TITLE = "Contacter l’organisateur pour préparer votre dossier";

function checkable(id: PreparationStep["id"]): id is PreparationStepKey {
  return (PREPARATION_STEP_KEYS as readonly string[]).includes(id);
}

/**
 * Ce que « Mon dossier » du compte dit de la préparation, pour une vente suivie (voir
 * `SalePreparationStepsForAccount`).
 */
export type PreparationProgress = {
  /** Une enchère plafond est enregistrée : l'étape du plafond est faite. */
  ceilingSaved: boolean;
  /** Statut Remporté ou Non remporté : la surenchère et le paiement passent au premier plan. */
  hearingOver: boolean;
  /** Les cases des étapes à cocher ; `null` quand le compte ne peut pas encore les enregistrer. */
  checks: {
    done: PreparationStepsDone;
    /** Un enregistrement est en cours (un clic reste accepté : il s'enregistre à la suite). */
    busy: boolean;
    onToggle: (step: PreparationStepKey) => void;
    /** La dernière étape enregistrée, dite dans la région vivante de la liste ; `null` : rien à dire. */
    saved: { step: PreparationStepKey; done: boolean } | null;
  } | null;
};

/** Ce que « Mon dossier » dit de la préparation d'une vente suivie. */
export type PreparationState = Pick<PreparationProgress, "ceilingSaved" | "hearingOver"> & {
  /** Les étapes cochées ; `null` quand la vente n'est pas suivie. */
  done: PreparationStepsDone | null;
};

/** La préparation lue dans « Mon dossier » ; `null` sans dossier ou sans suivi de la vente. */
export function preparationState(
  dossier: FavoriteDossier | null | undefined,
): PreparationState | null {
  if (!dossier?.followed) return null;
  return {
    ceilingSaved: savedBidCeiling(dossier) != null,
    hearingOver: dossier.personalStatus === "won" || dossier.personalStatus === "lost",
    done: dossier.preparationSteps,
  };
}

/**
 * La première ligne liée qui n'est pas faite, dans l'ordre de la liste : visite, pièces, plafond
 * (fait quand une enchère plafond est enregistrée), avocat, garantie. Les autres lignes ne se font
 * pas et ne comptent pas. `null` :
 * - sans cases (pas de suivi) ;
 * - tant qu'aucune case de CETTE liste n'est cochée (la liste ne sert pas encore au compte ; un
 *   plafond enregistré seul, ou une case d'une ligne que la vente n'a plus, ne suffit pas) ;
 * - quand la vente est remportée ou non (la liste met en avant l'après-audience) ;
 * - quand tout est fait.
 */
export function nextPreparationStep(
  steps: readonly PreparationStep[],
  state: PreparationState | null,
): OverviewAction | null {
  const done = state?.done;
  if (!state || !done || state.hearingOver) return null;
  if (!steps.some((step) => checkable(step.id) && done[step.id])) return null;
  for (const step of steps) {
    if (step.href == null) continue;
    const finished =
      step.id === "plafond" ? state.ceilingSaved : checkable(step.id) ? done[step.id] : null;
    if (finished === false) return { href: step.href, label: step.shortTitle ?? step.title };
  }
  return null;
}

type PreparationStepsInput = {
  sale: AuctionSale;
  /**
   * Où se prépare le plafond (`#calculation`, ou le panneau de prix sans calcul ouvert) et son nom
   * pour cette vente ; `null` quand la fiche ne propose pas de plafond pour elle.
   */
  ceiling: { href: string; term: string } | null;
  /** La date est en cours de vérification (relecture IA) : ni jour, ni heure, ni créneau de visite. */
  dateBlocked?: boolean;
  /** La mise à prix est en cours de vérification : la garantie, qui en dépend, n'est pas chiffrée. */
  priceBlocked?: boolean;
  /** La préparation enregistrée par le compte ; `null` sans vente suivie. */
  progress?: Pick<PreparationState, "ceilingSaved" | "hearingOver"> | null;
};

/**
 * Les lignes de la liste, dans leur ordre : seule source de la liste et de l'étape suivante de la
 * barre du bas (`nextPreparationStep`). `null` pour une vente passée, reportée ou annulée.
 */
export function preparationSteps({
  sale,
  ceiling,
  dateBlocked = false,
  priceBlocked = false,
  progress = null,
}: PreparationStepsInput) {
  const visitPlan = visitToPrepare(sale, { dateBlocked });
  if (!visitPlan) return null;
  const procedure = getSaleProcedure(sale);
  const tribunal = procedure.venueType === "tribunal";
  const keyFacts = saleKeyFacts(sale);
  // Les règles de l'avocat ne sont pas établies : la liste n'affirme pas qu'il est obligatoire.
  const rulesToConfirm = !saleProcedureIsConfirmed(procedure) || procedure.lawyerRequired !== true;

  const checklistLink = (
    <a
      href={VISIT_CHECKLIST_HREF}
      className="underline underline-offset-4"
      onClick={() => reportVisitChecklistOpened(sale.id)}
    >
      {VISIT_CHECKLIST_TITLE}
    </a>
  );
  const visit: PreparationStep =
    visitPlan.kind === "next"
      ? {
          id: "visite",
          when: "Visite",
          title: "Visiter le bien",
          href: "#rendez-vous",
          detail: (
            <>
              {visitPlan.slot} · {checklistLink}
            </>
          ),
        }
      : {
          id: "visite",
          when: "Visite",
          title: "Confirmer les visites et les modalités de participation",
          shortTitle: "Confirmer les visites",
          href: "#rendez-vous",
          detail: checklistLink,
        };
  const pieces = (when: string): PreparationStep => ({
    id: "pieces",
    when,
    title: "Consulter les conditions et les pièces officielles",
    shortTitle: "Consulter les pièces",
    href: SALE_DETAIL_PIECES_HREF,
  });

  let steps: PreparationStep[];
  if (tribunal) {
    const date = !dateBlocked && sale.sale_date ? sale.sale_date : null;
    const readable = date != null && Number.isFinite(new Date(date).getTime());
    // Heure contredite par le texte source : le jour reste avec la mention du haut de page, mais la
    // liste n'écrit pas l'heure contestée.
    const time = readable && !keyFacts.timeConflict ? saleHearingTime(date) : null;
    // Pas de montant calculé tant que la mise à prix est en cours de vérification (tête de fiche).
    const found = saleGuarantee(sale);
    const guarantee = priceBlocked && found?.origin === "calculated" ? null : found;
    const overbidDays = procedure.overbidAllowed === false ? null : procedure.overbidWindowDays;
    const paymentDays =
      procedure.legalFramework === "judicial_seizure" ? procedure.paymentDeadlineDays : null;
    steps = [
      visit,
      pieces("Avant l’audience"),
      ...(ceiling
        ? [
            {
              id: "plafond",
              when: "Avant l’audience",
              title: `Fixer votre ${ceiling.term}`,
              href: ceiling.href,
              detail: progress?.ceilingSaved ? (
                <span className="inline-flex items-center gap-1">
                  <Check aria-hidden className="size-4 shrink-0 text-gold-text" />
                  {BID_CEILING_SAVED_TEXT}
                </span>
              ) : (
                "le montant maximal que vous vous fixez"
              ),
            } satisfies PreparationStep,
          ]
        : []),
      ...(rulesToConfirm
        ? [
            {
              id: "organisateur",
              when: "Avant l’audience",
              title: ORGANIZER_STEP_TITLE,
              href: "#lawyer",
            } satisfies PreparationStep,
          ]
        : [
            {
              id: "avocat",
              when: "Avant l’audience",
              title: "Mandater un avocat",
              href: "#lawyer",
              detail: procedure.eligibleBar
                ? `Inscrit au ${lowerFirst(procedure.eligibleBar)}`
                : "Inscrit au barreau du tribunal",
            } satisfies PreparationStep,
            {
              id: "garantie",
              when: "Avant l’audience",
              title: "Préparer la garantie pour enchérir",
              shortTitle: "Préparer la garantie",
              // Le bloc des conditions de la vente, ouvert à tous les accès, donne le montant et sa note.
              href: "#participation",
              detail: (
                <>
                  {guarantee != null
                    ? `chèque de banque ou caution bancaire irrévocable de ${formatPrice(guarantee.amountEur)} (${guaranteeOrigin(guarantee)}), remis à votre avocat : ${
                        guarantee.origin === "calculated" && guarantee.publishedEur != null
                          ? "écart à vérifier"
                          : "à confirmer"
                      } dans le cahier des conditions de vente`
                    : "chèque de banque ou caution bancaire, remis à votre avocat"}{" "}
                  <Terme terme="garantie-encherir" bare />
                </>
              ),
            } satisfies PreparationStep,
          ]),
      {
        id: "audience",
        when: readable ? formatDayMonth(date) : "Date à confirmer",
        title: <Terme terme="adjudication">Audience d’adjudication</Terme>,
        detail: [
          readable && keyFacts.timeConflict ? SALE_TIME_CONFLICT_NOTE : null,
          [time ? `à ${time}` : null, procedure.venueName].filter(Boolean).join(", "),
          rulesToConfirm ? null : "votre avocat porte les enchères",
        ]
          .filter(Boolean)
          .join(" · "),
        keyStep: !progress?.hearingOver,
      },
      ...(overbidDays != null
        ? [
            {
              id: "surenchere",
              when: `+${overbidDays} jours`,
              title: <Terme terme="surenchere">Délai de surenchère</Terme>,
              detail:
                "l’adjudication n’est définitive qu’à l’expiration de ce délai, sauf surenchère",
              keyStep: progress?.hearingOver,
            } satisfies PreparationStep,
          ]
        : []),
      {
        id: "paiement",
        title: "Paiement du prix et des frais",
        keyStep: progress?.hearingOver,
        // Le délai légal de paiement ne vaut que pour la saisie immobilière ; ailleurs, le cahier le fixe.
        ...(paymentDays != null
          ? {
              when: `+${paymentDeadlineDelay(paymentDays)}`,
              detail: paymentDeadlineLabel(paymentDays),
            }
          : {
              when: "Après l’adjudication",
              detail: "dans le délai fixé par le cahier des conditions de vente",
            }),
      },
    ];
  } else {
    steps = [
      visit,
      // Hors tribunal, le moment de ces étapes n'a pas de libellé validé : la colonne reste vide.
      pieces(""),
      { id: "organisateur", when: "", title: ORGANIZER_STEP_TITLE, href: "#rendez-vous" },
    ];
  }

  return { steps, procedure, tribunal, rulesToConfirm };
}

/**
 * La liste des étapes de l'étape « Démarches », chacune menant au bloc de la fiche qui l'aide. Au
 * tribunal : visite, pièces, enchère plafond, avocat, garantie, audience, délai de surenchère et
 * paiement. Ailleurs : visites, pièces et organisateur. Rien pour une vente passée, reportée ou
 * annulée (le cadre de `#rendez-vous` le dit) ; une vente aux enchères en cours garde sa liste.
 */
export function SalePreparationSteps({
  sale,
  ceiling,
  dateBlocked = false,
  priceBlocked = false,
  progress = null,
}: Omit<PreparationStepsInput, "progress"> & {
  /** La préparation enregistrée par le compte ; `null` sans vente suivie. */
  progress?: PreparationProgress | null;
}) {
  const plan = preparationSteps({ sale, ceiling, dateBlocked, priceBlocked, progress });
  if (!plan) return null;
  const { steps, procedure, tribunal, rulesToConfirm } = plan;
  const checks = progress?.checks ?? null;
  const savedTitle = checks?.saved
    ? steps.find((step) => step.id === checks.saved?.step)?.title
    : null;

  return (
    <section id="sale-timeline" className={styles.card} aria-labelledby="sale-timeline-title">
      <div className={styles.cardHead}>
        <h3 id="sale-timeline-title">{preparationStepsTitle(procedure.venueType)}</h3>
        <a href="#rendez-vous" className={styles.cardLink}>
          Toutes les démarches
        </a>
      </div>
      <ol className={styles.timeline}>
        {steps.map((step) => {
          const check = checks && checkable(step.id) ? step.id : null;
          const titleId = `sale-step-${step.id}-title`;
          return (
            <li key={step.id} className={step.keyStep ? styles.keyStep : undefined}>
              <span className={styles.when}>{step.when}</span>
              <span className={styles.rail} aria-hidden />
              <span className={check ? `${styles.what} ${styles.checkable}` : styles.what}>
                <strong>
                  {step.href != null ? (
                    <a id={titleId} href={step.href} className="underline underline-offset-4">
                      {step.title}
                    </a>
                  ) : (
                    step.title
                  )}
                </strong>
                {step.detail ? <span>{step.detail}</span> : null}
                {check && checks ? (
                  // La case, hors du lien, porte le titre de l'étape et ce que la cocher veut dire
                  // (« : fait », lu sans être affiché).
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      aria-labelledby={`${titleId} ${titleId}-done`}
                      checked={checks.done[check]}
                      // `aria-busy` plutôt que `disabled` : la case garde le focus pendant
                      // l'enregistrement.
                      aria-busy={checks.busy}
                      onChange={() => checks.onToggle(check)}
                    />
                    <span id={`${titleId}-done`} hidden>
                      : fait
                    </span>
                  </label>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
      {checks ? (
        // Montée vide avec les cases, comme celles de « Mon dossier » : elle dit ensuite l'enregistrement.
        <p role="status" className="sr-only">
          {checks.saved && typeof savedTitle === "string"
            ? `${savedTitle} : ${checks.saved.done ? "fait" : "à faire"}`
            : ""}
        </p>
      ) : null}
      {tribunal && rulesToConfirm ? (
        <p className={styles.muted}>
          Règles à confirmer dans l’avis et le cahier des conditions de vente.
        </p>
      ) : null}
      {tribunal ? (
        <p className={styles.muted}>
          <Link href="/ventes-immobilieres-judiciaires" className="underline underline-offset-4">
            Le guide des ventes judiciaires
          </Link>
        </p>
      ) : null}
    </section>
  );
}

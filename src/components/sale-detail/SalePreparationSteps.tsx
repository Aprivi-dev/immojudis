"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Terme } from "@/components/ceiling/Terme";
import { SALE_DETAIL_PIECES_HREF } from "@/components/sale-detail/sale-detail-anchors";
import { listingSaleStatus, saleTimeConflict } from "@/lib/listing-evidence";
import { formatDayMonth, formatPrice } from "@/lib/format";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { paymentDeadlineLabel, saleEventKind } from "@/lib/sale-procedure-labels";
import { saleKeyFacts } from "@/lib/sale-key-facts";
import { saleHearingTime } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";
import styles from "./SaleOverview.module.css";

const PREPARATION_TITLES = {
  audience: "Préparer mon audience",
  seance: "Préparer ma séance",
  echeance: "Préparer mon échéance",
} as const;

type PreparationStep = {
  id: string;
  when: string;
  title: ReactNode;
  /** Le bloc de la fiche qui aide à franchir l'étape. */
  href?: string;
  detail?: ReactNode;
  keyStep?: boolean;
};

/**
 * « 19 nov. » et « 9 h 30 » (`saleHearingTime` : pas d'heure pour une audience datée sans heure),
 * ou `null` quand la date est à confirmer : retenue par la relecture, absente, illisible ou
 * contredite par le texte source.
 */
function hearingDate(
  sale: AuctionSale,
  dateBlocked: boolean,
): { day: string; time: string | null } | null {
  if (dateBlocked || !sale.sale_date || saleTimeConflict(sale)) return null;
  if (!Number.isFinite(new Date(sale.sale_date).getTime())) return null;
  return { day: formatDayMonth(sale.sale_date), time: saleHearingTime(sale.sale_date) };
}

function lowerFirst(text: string): string {
  return text ? text[0].toLocaleLowerCase("fr-FR") + text.slice(1) : text;
}

/**
 * La liste des étapes de l'étape « Démarches », chacune menant au bloc de la fiche qui l'aide. Au
 * tribunal : visite, pièces, enchère plafond, avocat et garantie, audience, délai de surenchère et
 * paiement ; une étape dont le délai n'est pas connu n'est pas écrite. Ailleurs : visites, pièces et
 * organisateur. Rien pour une vente passée, reportée ou annulée : le cadre de `#rendez-vous` le dit.
 */
export function SalePreparationSteps({
  sale,
  ceilingHref,
  dateBlocked = false,
  priceBlocked = false,
}: {
  sale: AuctionSale;
  /** Où se prépare l'enchère plafond (`#calculation`, ou le panneau de prix sans calcul ouvert). */
  ceilingHref: string;
  /** La date est en cours de vérification (relecture IA) : ni jour, ni heure, ni créneau de visite. */
  dateBlocked?: boolean;
  /** La mise à prix est en cours de vérification : la garantie, qui en dépend, n'est pas chiffrée. */
  priceBlocked?: boolean;
}) {
  if (listingSaleStatus(sale)) return null;
  const procedure = getSaleProcedure(sale);
  const tribunal = procedure.venueType === "tribunal";
  const eventKind = saleEventKind(procedure.venueType);
  const nextVisit = dateBlocked ? null : saleKeyFacts(sale).nextVisit;

  const visit: PreparationStep = nextVisit
    ? {
        id: "visite",
        when: "Visite",
        title: "Visiter le bien",
        href: "#rendez-vous",
        detail: nextVisit,
      }
    : {
        id: "visite",
        when: "Visite",
        title: "Confirmer les visites et les modalités de participation",
        href: "#rendez-vous",
      };
  const pieces = (when: string): PreparationStep => ({
    id: "pieces",
    when,
    title: "Consulter les conditions et les pièces officielles",
    href: SALE_DETAIL_PIECES_HREF,
  });

  let steps: PreparationStep[];
  if (tribunal) {
    const hearing = hearingDate(sale, dateBlocked);
    const guarantee = priceBlocked ? null : procedure.guaranteeAmountEur;
    const overbidDays = procedure.overbidAllowed === false ? null : procedure.overbidWindowDays;
    const paymentDays = procedure.paymentDeadlineDays;
    const hearingPlace = [hearing?.time ? `à ${hearing.time}` : null, procedure.venueName]
      .filter(Boolean)
      .join(", ");
    steps = [
      visit,
      pieces("Avant l’audience"),
      {
        id: "plafond",
        when: "Avant l’audience",
        title: "Fixer votre enchère plafond",
        href: ceilingHref,
        detail: "le prix à ne pas dépasser",
      },
      {
        id: "avocat",
        when: "Avant l’audience",
        title: "Mandater un avocat",
        href: "#lawyer",
        detail: (
          <>
            {procedure.eligibleBar
              ? `Inscrit au ${lowerFirst(procedure.eligibleBar)}`
              : "Inscrit au barreau du tribunal"}
            {guarantee != null ? (
              <>
                , avec la <Terme terme="garantie-encherir">garantie pour enchérir</Terme> de{" "}
                {formatPrice(guarantee)}
              </>
            ) : null}
          </>
        ),
      },
      {
        id: "audience",
        when: hearing?.day ?? "Date à confirmer",
        title: <Terme terme="adjudication">Audience d’adjudication</Terme>,
        detail: [hearingPlace, "votre avocat porte les enchères"].filter(Boolean).join(" · "),
        keyStep: true,
      },
      ...(overbidDays != null
        ? [
            {
              id: "surenchere",
              when: `+${overbidDays} jours`,
              title: <Terme terme="surenchere">Délai de surenchère</Terme>,
              detail: "la vente n’est définitive qu’après ce délai",
            },
          ]
        : []),
      ...(paymentDays != null
        ? [
            {
              id: "paiement",
              when: paymentDays === 60 ? "+2 mois" : `+${paymentDays} jours`,
              title: "Paiement du prix et des frais",
              detail: paymentDeadlineLabel(paymentDays),
            },
          ]
        : []),
    ];
  } else {
    steps = [
      visit,
      // Hors tribunal, le moment de ces étapes n'a pas de libellé validé : la colonne reste vide.
      pieces(""),
      {
        id: "organisateur",
        when: "",
        title: "Contacter l’organisateur pour préparer votre dossier",
        href: "#rendez-vous",
      },
    ];
  }

  return (
    <section id="sale-timeline" className={styles.card} aria-labelledby="sale-timeline-title">
      <div className={styles.cardHead}>
        <h3 id="sale-timeline-title">
          {eventKind ? PREPARATION_TITLES[eventKind] : "Vos prochaines étapes"}
        </h3>
        <a href="#rendez-vous" className={styles.cardLink}>
          Toutes les démarches
        </a>
      </div>
      <ol className={styles.timeline}>
        {steps.map((step) => (
          <li key={step.id} className={step.keyStep ? styles.keyStep : undefined}>
            <span className={styles.when}>{step.when}</span>
            <span className={styles.rail} aria-hidden />
            <span className={styles.what}>
              <strong>
                {step.href ? (
                  <a href={step.href} className="underline underline-offset-4">
                    {step.title}
                  </a>
                ) : (
                  step.title
                )}
              </strong>
              {step.detail ? <span>{step.detail}</span> : null}
            </span>
          </li>
        ))}
      </ol>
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

"use client";

import { useQuery } from "@tanstack/react-query";
import {
  feesRules,
  outlookRules,
  type AudienceOutlookResponse,
  type OutlookRule,
} from "@/lib/audience-outlook";
import { fetchAudienceOutlook } from "@/lib/client-api/dossier";
import { formatDate } from "@/lib/format/dates";
import { formatPrice } from "@/lib/format/numbers";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleLegalFramework } from "@/lib/types";
import styles from "./DossierInsights.module.css";
import { foldedPart, LawFold, LawText, shownPart, useLawFolds } from "./LawFold";
import { ClosedForSale } from "./UnlockCallToAction";

const STRONG_SIGNALS = new Set(["cancelled", "postponed", "source_absent"]);

function Rules({ rules }: { rules: readonly OutlookRule[] }) {
  return (
    <ul className={styles.steps}>
      {rules.map((rule) => (
        <li key={rule.detail ?? rule.caution} className={styles.step}>
          <LawText rule={rule} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Les règles de la loi sous leur titre. Sur téléphone, leur texte général se replie ; les échéances
 * et les avertissements (`caution`) se lisent dessous.
 */
function LawRules({ title, rules }: { title: string; rules: readonly OutlookRule[] }) {
  const folds = useLawFolds();
  const folded = folds ? rules.flatMap((rule) => foldedPart(rule) ?? []) : [];
  const shown = folds ? rules.flatMap((rule) => shownPart(rule) ?? []) : rules;
  const heading = <h4>{title}</h4>;
  return (
    <>
      {folded.length ? (
        <LawFold summary={heading}>
          <Rules rules={folded} />
        </LawFold>
      ) : (
        heading
      )}
      {shown.length ? <Rules rules={shown} /> : null}
    </>
  );
}

/**
 * Deux cartes d'une vente au tribunal : « La vente aura-t-elle vraiment lieu ? » (faits observés sur
 * l'annonce et causes légales de report, sans probabilité) et « Les frais préalables » (montant
 * publié, sinon fourchette observée). Offre Analyse, ou vente débloquée ; pour les autres comptes, le
 * bloc dit seulement qu'il est fermé, sans le nombre de signaux.
 */
export function AudienceOutlookSection({
  saleId,
  enabled,
  legalFramework,
  access = "discovery",
  userKey = null,
}: {
  saleId: string;
  enabled: boolean;
  legalFramework: SaleLegalFramework | null;
  access?: SaleAccessMode;
  userKey?: string | null;
}) {
  const query = useQuery<AudienceOutlookResponse>({
    queryKey: queryKeys.saleDossier("outlook", saleId, access, userKey),
    queryFn: () => fetchAudienceOutlook(saleId),
    enabled,
    staleTime: 10 * 60_000,
  });
  // Sans réponse (chargement, erreur) rien ne s'affiche : ces cartes complètent l'historique de la vente.
  if (!enabled || !query.data) return null;
  const data = query.data;

  if (data.access === "teaser") {
    return (
      <section id="tenue-de-la-vente" className={styles.card} aria-labelledby="outlook-title">
        <h3 id="outlook-title">La vente aura-t-elle vraiment lieu ?</h3>
        <p className={styles.lead}>
          <ClosedForSale describedBy="outlook-title" />
        </p>
      </section>
    );
  }

  const { signals, fees, firstSeenAt, sourcesOnline } = data;
  return (
    <>
      <section id="tenue-de-la-vente" className={styles.card} aria-labelledby="outlook-title">
        <h3 id="outlook-title">La vente aura-t-elle vraiment lieu ?</h3>
        <p className={styles.lead}>
          Personne ne peut le garantir, et nous ne donnons pas de probabilité. Voici ce qui a été
          observé sur cette annonce, puis ce que la loi permet encore avant l’audience.
        </p>
        {signals.length ? (
          signals.map((signal) => (
            <article key={signal.kind} className={styles.item}>
              <div className={styles.itemHeader}>
                <p className={styles.itemTitle}>{signal.title}</p>
                <span
                  className={`${styles.badge} ${STRONG_SIGNALS.has(signal.kind) ? styles.strong : styles.medium}`}
                >
                  {STRONG_SIGNALS.has(signal.kind) ? "À vérifier" : "À savoir"}
                </span>
              </div>
              <p className={styles.itemDetail}>{signal.detail}</p>
            </article>
          ))
        ) : (
          <p className={`${styles.highlight} ${styles.calm}`}>
            Aucun signal relevé : la date d’audience n’a pas changé
            {firstSeenAt ? ` depuis la première publication (${formatDate(firstSeenAt)})` : ""}
            {sourcesOnline > 0
              ? `, aucun report n’est annoncé et l’annonce reste en ligne sur ${sourcesOnline === 1 ? "la source vérifiée" : `les ${sourcesOnline} sources vérifiées`}`
              : " et aucun report n’est annoncé"}
            . Cela ne garantit pas la tenue de la vente.
          </p>
        )}
        <LawRules
          title="Ce que la loi permet encore avant l’audience"
          rules={outlookRules(legalFramework)}
        />
        <p className={styles.note}>
          Signaux relevés par notre collecte sur les annonces publiées ; le montant de la dette et
          l’identité des parties ne sont ni recherchés ni affichés. Seul l’avocat poursuivant ou le
          greffe confirme, la veille, que la vente est maintenue ; même confirmée, elle peut encore
          être reportée à l’audience. Information générale, pas un conseil juridique.
        </p>
      </section>

      <section id="frais-prealables" className={styles.card} aria-labelledby="fees-title">
        <h3 id="fees-title">Les frais préalables</h3>
        <p className={styles.lead}>
          Ce sont les frais de la procédure, payés par l’acheteur en plus du prix d’adjudication.
          Les annonces ne les chiffrent souvent que peu de temps avant l’audience.
        </p>
        {fees.published != null ? (
          <div className={styles.figures}>
            <div className={styles.figure}>
              <p className={styles.figureLabel}>Montant publié pour cette vente</p>
              <p className={styles.figureValue}>{formatPrice(fees.published)}</p>
              <p className={styles.figureLabel}>À faire confirmer avant l’audience</p>
            </div>
          </div>
        ) : (
          <>
            {fees.unread ? (
              <p className={`${styles.highlight} ${styles.calm}`}>
                L’annonce publie un montant que notre lecture automatique n’a pas su isoler :
                consultez l’annonce d’origine.
              </p>
            ) : fees.pendingNote ? (
              <p className={`${styles.highlight} ${styles.calm}`}>
                L’annonce indique : « {fees.pendingNote} »
              </p>
            ) : (
              <p className={`${styles.highlight} ${styles.calm}`}>
                Le montant n’est pas encore publié pour cette vente.
              </p>
            )}
            {fees.observed ? (
              <>
                <div className={styles.figures}>
                  <div className={styles.figure}>
                    <p className={styles.figureLabel}>La moitié des montants publiés</p>
                    <p className={styles.figureValue}>
                      {formatPrice(fees.observed.low)} à {formatPrice(fees.observed.high)}
                    </p>
                  </div>
                  <div className={styles.figure}>
                    <p className={styles.figureLabel}>Montant médian</p>
                    <p className={styles.figureValue}>{formatPrice(fees.observed.median)}</p>
                  </div>
                  <div className={styles.figure}>
                    <p className={styles.figureLabel}>Du plus bas au plus haut</p>
                    <p className={styles.figureValue}>
                      {formatPrice(fees.observed.min)} à {formatPrice(fees.observed.max)}
                    </p>
                  </div>
                </div>
                <p className={styles.note}>
                  Fourchette observée sur {fees.observed.count} ventes dont le montant a été publié
                  {fees.observed.scope === "tribunal"
                    ? " devant ce tribunal"
                    : ", tous tribunaux confondus (trop peu de montants publiés devant ce tribunal pour une fourchette locale)"}
                  . C’est un ordre de grandeur sur peu de ventes, pas une estimation des frais de
                  celle-ci : ils dépendent de la procédure.
                </p>
              </>
            ) : (
              <p className={styles.note}>
                Trop peu de montants publiés sur d’autres ventes pour donner une fourchette fiable.
                Demandez le montant à l’avocat poursuivant dans la semaine qui précède l’audience.
              </p>
            )}
          </>
        )}
        <LawRules title="Ce que dit la loi" rules={feesRules(legalFramework)} />
      </section>
    </>
  );
}

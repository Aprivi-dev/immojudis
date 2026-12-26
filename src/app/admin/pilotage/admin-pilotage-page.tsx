"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AdminPanel, AdminSectionHeading, AdminShell } from "@/components/admin/AdminShell";
import { formatInteger, queryErrorMessage } from "@/components/admin/admin-format";
import { AdminPanelLoading, useAdminRefresh } from "@/components/admin/admin-ui";
import { formatDate, formatPrice, formatShareAsPercent, formatShortDateTime } from "@/lib/format";
import type { AdminActivation, DiscoveryUnlocks } from "@/lib/admin-activation";
import type { BidCeilingSummary } from "@/lib/admin-bid-ceilings";
import type { AdminBillingPilotage } from "@/lib/admin-billing-pilotage";
import type {
  AdminDossierAiPilotage,
  DossierAiCount,
  AdminDossierAiTokens,
} from "@/lib/admin-dossier-ai-pilotage";
import { DOSSIER_AI_PRICES_READ_ON, type DossierAiTokenCounts } from "@/lib/dossier-ai-prices";
import type { OfferOpeningSurveySummary } from "@/lib/admin-offer-opening-survey";
import type {
  AdminPilotageResponse,
  PilotageCount,
  PilotagePeriod,
  SaleReminderAccuracy,
  SaleReminderAccuracyVerdict,
} from "@/lib/admin-pilotage";
import type {
  SaleSignalFeedbackSummary,
  SignalFeedbackCounts,
} from "@/lib/admin-sale-signal-feedback";
import { fetchAdminOfferOpeningInterviewees, fetchAdminPilotage } from "@/lib/client-api/admin";
import { MASKED_COUNT, PILOTAGE_MASK_BELOW, type MaskedCount } from "@/lib/pilotage-masking";
import { SALE_SIGNAL_REASON_LABELS, type SaleSignal } from "@/lib/sale-signal-feedback";

export const PILOTAGE_QUERY_KEY = ["admin-pilotage"] as const;

/** Libellé d'un chiffre absent : jamais un zéro à la place. */
export const NOT_MEASURED = "non mesuré";

/**
 * Libellé d'un nombre inférieur à `PILOTAGE_MASK_BELOW`, jamais affiché : avec peu de comptes, il
 * désigne des personnes.
 */
export const MASKED = `moins de ${PILOTAGE_MASK_BELOW}`;

/** Sous ce nombre de comptes, les chiffres ne permettent pas de conclure. */
export const PILOTAGE_MIN_ACCOUNTS = 30;

type Row = {
  label: string;
  value: (period: PilotagePeriod) => PilotageCount;
  /** Comptes distincts, affichés sous les occurrences. */
  accounts?: (period: PilotagePeriod) => PilotageCount;
  /** Ligne de détail d'une ligne précédente (retrait à gauche). */
  detail?: boolean;
  /** Les événements n'existent que depuis le début de la mesure. */
  event?: boolean;
};

type Section = { title: string; rows: Row[] };

/** Plafonds quotidiens d'avant la distinction compte / adresse : le total moins les deux détails. */
function dailyUndistinguished(period: PilotagePeriod): PilotageCount {
  const { daily, dailyAccount, dailyShared } = period.events.quotaReached;
  if (daily == null || dailyAccount == null || dailyShared == null) return null;
  return Math.max(0, daily - dailyAccount - dailyShared);
}

const SECTIONS: Section[] = [
  {
    title: "Comptes (administrateurs exclus)",
    rows: [
      { label: "Inscriptions (comptes créés)", value: (p) => p.signups },
      {
        label: "dont adresse email confirmée",
        value: (p) => p.signupsConfirmed,
        detail: true,
      },
      { label: "Comptes actifs (au moins une connexion)", value: (p) => p.activeAccounts },
      {
        label: "dont nouveaux (créés dans la période)",
        value: (p) => p.activeNew,
        detail: true,
      },
      {
        label: "dont revenus (créés avant la période)",
        value: (p) => p.activeReturning,
        detail: true,
      },
    ],
  },
  {
    title: "Parcours (événements : occurrences, puis comptes distincts)",
    rows: [
      {
        label: "Déblocages gratuits ou par crédit (hors achats)",
        value: (p) => p.events.unlocks,
        accounts: (p) => p.events.accounts.unlocks,
        event: true,
      },
      {
        label: "Quotas atteints",
        value: (p) => p.events.quotaReached.total,
        accounts: (p) => p.events.accounts.quotaReached.total,
        event: true,
      },
      {
        label: "dont déblocage gratuit déjà utilisé",
        value: (p) => p.events.quotaReached.unlocks,
        accounts: (p) => p.events.accounts.quotaReached.unlocks,
        detail: true,
        event: true,
      },
      {
        label: "dont favoris",
        value: (p) => p.events.quotaReached.favorites,
        accounts: (p) => p.events.accounts.quotaReached.favorites,
        detail: true,
        event: true,
      },
      {
        label: "dont plafonds quotidiens",
        value: (p) => p.events.quotaReached.daily,
        accounts: (p) => p.events.accounts.quotaReached.daily,
        detail: true,
        event: true,
      },
      {
        label: "plafond quotidien du compte (limite par compte)",
        value: (p) => p.events.quotaReached.dailyAccount,
        accounts: (p) => p.events.accounts.quotaReached.dailyAccount,
        detail: true,
        event: true,
      },
      {
        label: "plafond quotidien de l’adresse ou du site (limite partagée)",
        value: (p) => p.events.quotaReached.dailyShared,
        accounts: (p) => p.events.accounts.quotaReached.dailyShared,
        detail: true,
        event: true,
      },
      {
        label: "plafond quotidien, avant la distinction compte / adresse",
        value: dailyUndistinguished,
        detail: true,
        event: true,
      },
      {
        label: "Fiches avec valeur de référence servie",
        value: (p) => p.events.bidCeilings,
        accounts: (p) => p.events.accounts.bidCeilings,
        event: true,
      },
      {
        label: "Exports agenda (.ics)",
        value: (p) => p.events.calendarExports,
        accounts: (p) => p.events.accounts.calendarExports,
        event: true,
      },
      {
        label: "Clics d’email",
        value: (p) => p.events.emailClicks.total,
        accounts: (p) => p.events.accounts.emailClicks.total,
        event: true,
      },
      {
        label: "dont alertes",
        value: (p) => p.events.emailClicks.alert,
        accounts: (p) => p.events.accounts.emailClicks.alert,
        detail: true,
        event: true,
      },
      {
        label: "dont rappels d’audience",
        value: (p) => p.events.emailClicks.reminder,
        accounts: (p) => p.events.accounts.emailClicks.reminder,
        detail: true,
        event: true,
      },
    ],
  },
  {
    title: "Dossiers et rappels",
    rows: [
      {
        label: "Dossiers enregistrés (statut ou enchère plafond sur un favori)",
        value: (p) => p.dossiers,
        accounts: (p) => p.dossierAccounts,
      },
      {
        label: "Rappels d’audience envoyés",
        value: (p) => p.remindersSent,
        accounts: (p) => p.reminderAccounts,
      },
    ],
  },
  {
    title: "Alertes",
    rows: [{ label: "Alertes créées", value: (p) => p.alertsCreated }],
  },
  {
    title: "Intérêt pour l’offre Analyse (liste d’attente)",
    rows: [{ label: "Demandes « Me prévenir de l’ouverture »", value: (p) => p.waitlistRequests }],
  },
];

/** Libellé d'une valeur que le serveur n'a pas transmise (de 0 à 4, ou qui en redonnerait une). */
export const SERVER_MASKED = "masqué";

/**
 * Fenêtre commune des cartes « Paiements et accès payants » et « Lecture par IA des dossiers », calculée
 * en base (`admin_pilotage_billing`, `admin_pilotage_dossier_ai_requests`) : un rechargement ne date pas
 * un événement du jour.
 */
const FULL_DAYS_WINDOW = "30 derniers jours complets, hors aujourd’hui (jours civils de Paris)";

/** Un nombre à afficher : « non mesuré », « masqué » par le serveur, « moins de 5 » ou le nombre. */
export function formatCount(value: PilotageCount | MaskedCount): string {
  if (value == null) return NOT_MEASURED;
  if (value === MASKED_COUNT) return SERVER_MASKED;
  return value < PILOTAGE_MASK_BELOW ? MASKED : formatInteger(value);
}

/**
 * Une part en pourcentage entier, ou « moins de 5 » quand le numérateur, le dénominateur ou leur écart
 * est inférieur à 5 : avec le dénominateur affiché, la part redonnerait un numérateur masqué, ou son
 * complément.
 */
function maskedShare(numerator: number, denominator: number): string {
  const smallest = Math.min(numerator, denominator, denominator - numerator);
  if (smallest < PILOTAGE_MASK_BELOW) return MASKED;
  return formatShareAsPercent(numerator / denominator);
}

/** Une ligne de `CountList` ; `measured: false` quand la donnée est absente (« non mesuré »). */
type CountLine = { label: string; text: string; measured: boolean; detail?: boolean };

function countLine(label: string, value: PilotageCount | MaskedCount, detail = false): CountLine {
  return { label, text: formatCount(value), measured: value != null, detail };
}

/** Une part se calcule quand numérateur et dénominateur sont connus, le dénominateur non nul. */
function measurableShare(
  numerator: number | null,
  denominator: number | null,
): [number, number] | null {
  return numerator != null && denominator != null && denominator > 0
    ? [numerator, denominator]
    : null;
}

function shareLine(label: string, numerator: number | null, denominator: number | null): CountLine {
  return {
    label,
    text: formatShare(numerator, denominator),
    measured: measurableShare(numerator, denominator) != null,
  };
}

/** Les lignes « libellé : nombre » d'une carte ; une donnée absente s'affiche en petit et plus pâle. */
function CountList({ lines }: { lines: CountLine[] }) {
  return (
    <dl className="mt-2 grid gap-y-1.5 text-sm">
      {lines.map((line) => (
        <div key={line.label} className="flex items-baseline justify-between gap-3">
          <dt className={line.detail ? "pl-4 text-brand-navy/70" : "text-brand-navy/70"}>
            {line.label}
          </dt>
          <dd
            className={`tabular-nums ${
              line.measured ? "font-semibold" : "text-xs text-brand-navy/70"
            }`}
          >
            {line.text}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Critère écrit de passage des rappels à `on` (voir `docs/runbooks/activation-rappels-audience.md`). */
const REMINDER_FALSE_ALERT_MAX_PERCENT = 2;
const REMINDER_FALSE_ALERT_MIN_SAMPLE = 100;

export const REMINDER_VERDICT_LABELS: Record<SaleReminderAccuracyVerdict, string> = {
  met: "Critère atteint : le passage à « on » est justifié",
  not_met: "Critère non atteint : les rappels restent en « internal »",
  insufficient_sample: "Échantillon insuffisant : on ne conclut pas",
  unavailable: "Mesure indisponible",
};

/** Un taux entre 0 et 1 en pourcentage (« 1,5 % ») ; masqué sous le seuil d'affichage de la page. */
export function formatReminderRate(accuracy: SaleReminderAccuracy | null): string {
  if (!accuracy || accuracy.contradictionRate == null) return NOT_MEASURED;
  if (accuracy.measuredReminders != null && accuracy.measuredReminders < PILOTAGE_MASK_BELOW) {
    return MASKED;
  }
  return formatShareAsPercent(accuracy.contradictionRate, 1);
}

export function AdminPilotagePage() {
  const { isRefreshing, refresh } = useAdminRefresh(PILOTAGE_QUERY_KEY);
  const query = useQuery({
    queryKey: PILOTAGE_QUERY_KEY,
    queryFn: fetchAdminPilotage,
    staleTime: 60_000,
  });

  return (
    <AdminShell
      title="Pilotage"
      description="Chiffres exacts des 7 et 30 derniers jours. Aucune liste de personnes, sauf, à la demande, celles qui ont accepté un entretien."
      onRefresh={() => void refresh()}
      isRefreshing={isRefreshing}
    >
      <div className="max-w-5xl">
        {query.isPending ? <AdminPanelLoading label="des chiffres de pilotage" /> : null}
        {query.isError ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            {queryErrorMessage(query.error, "Pilotage indisponible")}
            <button
              type="button"
              className="admin-button-secondary mt-3 block"
              onClick={() => void query.refetch()}
            >
              Réessayer
            </button>
          </div>
        ) : null}
        {query.data ? <PilotageTables data={query.data} /> : null}
      </div>
    </AdminShell>
  );
}

type Column = { key: string; label: string; period: PilotagePeriod | null };

function PilotageTables({ data }: { data: AdminPilotageResponse }) {
  const week = data.windows.find((window) => window.days === 7);
  const month = data.windows.find((window) => window.days === 30);
  const columns: Column[] = [
    { key: "7", label: "7 jours", period: week ?? null },
    { key: "7-previous", label: "7 jours précédents", period: week?.previous ?? null },
    { key: "30", label: "30 jours", period: month ?? null },
  ];
  const measuredSince = data.eventsMeasuredSince;
  const snapshot = data.snapshot;
  const stateRows: Array<{ label: string; value: PilotageCount }> = [
    { label: "Comptes (administrateurs exclus)", value: snapshot.accountsTotal },
    { label: "dont adresse email confirmée", value: snapshot.accountsConfirmed },
    {
      label: "Consentements actifs aux rappels d’audience",
      value: snapshot.reminderConsentsActive,
    },
    { label: "Dossiers enregistrés en tout", value: snapshot.dossiersTotal },
    { label: "Demandes de liste d’attente actives", value: data.waitlistActive },
  ];
  const lowVolume =
    snapshot.accountsTotal == null || snapshot.accountsTotal < PILOTAGE_MIN_ACCOUNTS;

  return (
    <>
      {lowVolume ? (
        <p
          role="note"
          className="mb-4 rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm leading-6 text-brand-navy"
        >
          <strong>
            Sous environ {PILOTAGE_MIN_ACCOUNTS} comptes, ces chiffres ne permettent pas de
            conclure.
          </strong>{" "}
          Ils décrivent quelques personnes, pas une tendance : une variation d’un ou deux comptes
          suffit à tout changer.
        </p>
      ) : null}
      <AdminPanel className="p-5">
        <AdminSectionHeading title="Agrégats sur 7 et 30 jours glissants" />
        {/* Texte secondaire en /70 : la description du titre partagé est plus pâle. */}
        <p className="mt-1 text-sm text-brand-navy/70">
          {data.generatedAt ? `Calculés le ${formatShortDateTime(data.generatedAt)}. ` : ""}
          Une donnée absente s’affiche « {NOT_MEASURED} », jamais zéro ; un nombre inférieur à{" "}
          {PILOTAGE_MASK_BELOW} s’affiche « {MASKED} ».
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <caption className="sr-only">
              Chiffres de pilotage : 7 jours, 7 jours précédents et 30 jours glissants
            </caption>
            <thead>
              <tr className="border-b border-brand-navy/12 text-xs uppercase tracking-[0.08em] text-brand-navy/70">
                <th scope="col" className="py-2 pr-4 font-semibold">
                  Mesure
                </th>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className="px-3 py-2 text-right font-semibold">
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            {SECTIONS.map((section) => (
              <tbody key={section.title}>
                <tr>
                  <th
                    scope="rowgroup"
                    colSpan={1 + columns.length}
                    className="pb-1 pt-5 text-left text-xs font-semibold uppercase tracking-[0.08em] text-gold-text"
                  >
                    {section.title}
                  </th>
                </tr>
                {section.rows.map((row) => (
                  <tr key={row.label} className="border-b border-brand-navy/8">
                    <th
                      scope="row"
                      className={`py-2 pr-4 font-normal ${
                        row.detail ? "pl-5 text-brand-navy/70" : "font-medium"
                      }`}
                    >
                      {row.label}
                    </th>
                    {columns.map((column) => {
                      const period = column.period;
                      const value = period ? row.value(period) : null;
                      const accounts = period && row.accounts ? row.accounts(period) : null;
                      const partial =
                        row.event &&
                        period &&
                        value != null &&
                        !period.eventsComplete &&
                        measuredSince;
                      return (
                        <td key={column.key} className="px-3 py-2 text-right tabular-nums">
                          <span
                            className={
                              value == null ? "text-xs text-brand-navy/70" : "font-semibold"
                            }
                          >
                            {formatCount(value)}
                          </span>
                          {accounts != null ? (
                            <span className="block text-xs font-normal text-brand-navy/70">
                              {formatCount(accounts)} comptes
                            </span>
                          ) : null}
                          {partial ? (
                            <span className="block text-xs font-normal text-brand-navy/70">
                              depuis le {formatDate(measuredSince)}
                            </span>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </AdminPanel>

      <AdminPanel className="mt-6 p-5">
        <AdminSectionHeading title="État à cet instant" />
        <p className="mt-1 text-sm text-brand-navy/70">
          Ces nombres ne dépendent d’aucune fenêtre.
        </p>
        <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {stateRows.map(({ label, value }) => (
            <div key={label} className="flex items-baseline justify-between gap-3">
              <dt className="text-brand-navy/70">{label}</dt>
              <dd
                className={`tabular-nums ${
                  value == null ? "text-xs text-brand-navy/70" : "font-semibold"
                }`}
              >
                {formatCount(value)}
              </dd>
            </div>
          ))}
        </dl>
      </AdminPanel>

      <ReminderAccuracyCard accuracy={data.saleReminders ?? null} />

      <ActivationCard activation={data.activation ?? null} />

      <DiscoveryUnlocksCard discoveryUnlocks={data.activation?.discoveryUnlocks ?? null} />

      <BillingCard billing={data.billing ?? null} />

      <DossierAiCard dossierAi={data.dossierAi ?? null} />

      <DossierAiTokensCard tokens={data.dossierAiTokens ?? null} />

      <BidCeilingCard summary={data.bidCeilings ?? null} />

      <SignalFeedbackCard summary={data.signalFeedback ?? null} />

      <OfferOpeningSurveyCard summary={data.offerOpeningSurvey ?? null} />

      <AdminPanel className="mt-6 p-5">
        <AdminSectionHeading title="Comment lire ces chiffres" />
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-brand-navy/70">
          <li>
            Les fenêtres sont glissantes (7 ou 30 jours avant le calcul). « 7 jours précédents » est
            la semaine d’avant, sans chevauchement : elle sert à comparer une semaine à la
            précédente. Les administrateurs ne sont comptés nulle part. Aucun nom, aucune adresse :
            des nombres seulement ; un nombre inférieur à {PILOTAGE_MASK_BELOW} est masqué.
          </li>
          <li>
            Pour un événement, le premier nombre est le nombre d’occurrences et le second le nombre
            de comptes distincts : un compte qui atteint un plafond sur dix ventes pèse dix dans
            l’un, un dans l’autre.
          </li>
          <li>
            « Plafond quotidien du compte » : le compte a épuisé sa limite du jour. « Plafond de
            l’adresse ou du site » : la limite de son adresse, ou la limite de tout le site, l’a
            arrêté sans qu’il ait rien épuisé lui-même. Les plafonds d’avant cette distinction sont
            comptés à part.
          </li>
          <li>
            Inscriptions et alertes sont celles qui existent encore : un compte ou une alerte
            supprimé depuis n’est plus compté. Une inscription confirmée est un compte dont
            l’adresse email est confirmée. Un compte actif est un compte dont la dernière connexion
            tombe dans la fenêtre : nouveau s’il a été créé dans la fenêtre, revenu sinon.
          </li>
          <li>
            Un dossier est un favori sur lequel le compte a posé un statut ou une enchère plafond,
            compté dans la fenêtre où il l’a fait. Les rappels envoyés viennent du journal des
            rappels (envois réussis seulement) ; les consentements actifs sont ceux qui existent à
            cet instant.
          </li>
          <li>
            Les événements ne sont enregistrés que depuis le début de la mesure
            {measuredSince ? ` (${formatDate(measuredSince)})` : ""}. Tant qu’une fenêtre commence
            avant, son chiffre est exact mais partiel, et la date est indiquée sous le nombre. Un
            même compte compte une fois par jour pour un même événement sur une même vente. Ils sont
            conservés 90 jours.
          </li>
          <li>
            « Fiches avec valeur de référence servie » compte les ventes pour lesquelles la valeur
            de référence du plafond a été servie à un compte : le calcul du plafond se fait dans le
            navigateur, et la valeur est servie à l’ouverture de toute fiche d’un compte Analyse
            (essai compris), sans que le plafond ait été travaillé. « Exports agenda » ne compte que
            les comptes connectés (le fichier est public).
          </li>
          <li>
            « Clics d’email » compte les ouvertures des liens suivis des alertes et des rappels. Une
            messagerie ou un antivirus qui ouvre le lien compte aussi : le chiffre est un maximum.
          </li>
        </ul>
      </AdminPanel>
    </>
  );
}

/** Fausses alertes des rappels d'audience : un rappel contredit par un changement de jour d'audience. */
function ReminderAccuracyCard({ accuracy }: { accuracy: SaleReminderAccuracy | null }) {
  const maxPercent = accuracy ? accuracy.maxRate * 100 : REMINDER_FALSE_ALERT_MAX_PERCENT;
  const minSample = accuracy ? accuracy.minimumSample : REMINDER_FALSE_ALERT_MIN_SAMPLE;
  const rate = formatReminderRate(accuracy);
  const measured = accuracy?.measuredReminders ?? null;
  const verdict = REMINDER_VERDICT_LABELS[accuracy?.verdict ?? "unavailable"];

  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Fausses alertes des rappels" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Un rappel d’audience (J-7 ou J-1) est une fausse alerte quand la date d’audience de la vente
        change vers un autre jour dans les 72 heures qui suivent son envoi. Mesure sur{" "}
        {accuracy?.windowDays ?? 30} jours glissants, parmi les rappels dont ces 72 heures sont
        écoulées.
      </p>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-brand-navy/70">Taux de fausses alertes</dt>
          <dd
            className={`tabular-nums ${
              rate === NOT_MEASURED ? "text-xs text-brand-navy/70" : "font-semibold"
            }`}
          >
            {rate}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-brand-navy/70">Rappels mesurés</dt>
          <dd
            className={`tabular-nums ${
              measured == null ? "text-xs text-brand-navy/70" : "font-semibold"
            }`}
          >
            {formatCount(measured)}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3 sm:col-span-2">
          <dt className="text-brand-navy/70">Verdict</dt>
          <dd className="text-right font-semibold">{verdict}</dd>
        </div>
      </dl>
      <p className="mt-3 text-sm leading-6 text-brand-navy/70">
        Critère de passage à « on » : moins de {formatInteger(maxPercent)} % de fausses alertes sur
        au moins {formatInteger(minSample)} rappels mesurés.
      </p>
    </AdminPanel>
  );
}

/** Les signaux dont la page lit les retours, avec leur libellé et leurs motifs (dans cet ordre). */
/**
 * Estimations servies (événement `bid_ceiling_calculated`, nom conservé pour les données déjà
 * enregistrées) : l'indicateur d'usage qui restait lisible pendant l'offre de lancement, désormais
 * coupée, où aucun déblocage n'était consommé (tous les comptes avaient l'accès Analyse).
 * L'estimation part à l'ouverture de la fiche, avant tout calcul : elle ne dit pas qu'un plafond a
 * été travaillé (le calcul se fait dans le navigateur, mesuré à part par l'événement d'audience
 * `ceiling_viewed`).
 */
function BidCeilingCard({ summary }: { summary: BidCeilingSummary | null }) {
  const windows = [7, 30].map((days) => summary?.windows.find((window) => window.days === days));
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Estimations servies" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Comptes ayant reçu l’estimation de marché d’au moins une fiche et ventes concernées. Elle
        est servie à l’ouverture de la fiche, avant tout calcul : ce n’est pas un plafond calculé.
        Pendant l’offre de lancement, désormais coupée, aucun déblocage n’était consommé : sur une
        fenêtre qui la recouvre, les lignes « Déblocages » ci-dessus sous-estiment l’usage ;
        celle-ci, non. Administrateurs exclus.
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {[7, 30].map((days, index) => {
          const window = windows[index];
          const lines = [
            countLine("Comptes ayant reçu au moins une estimation", window?.accounts ?? null),
            countLine("Ventes concernées", window?.sales ?? null),
            countLine(
              "Estimations servies (une par compte, vente et jour)",
              window?.occurrences ?? null,
            ),
          ];
          return (
            <div key={days} data-window={days}>
              <h3 className="text-sm font-semibold text-brand-navy">{days} jours</h3>
              <CountList lines={lines} />
            </div>
          );
        })}
      </div>
    </AdminPanel>
  );
}

const FEEDBACK_SIGNALS: Array<{ signal: SaleSignal; label: string; reasons: string[] }> = [
  {
    signal: "market_gap_band",
    label: "Écart au marché (bande)",
    reasons: ["estimate_too_high", "estimate_too_low"],
  },
  {
    signal: "points_to_verify",
    label: "Points à vérifier",
    reasons: ["point_wrong", "point_missing"],
  },
  {
    signal: "pepite",
    label: "Repère Pépite",
    reasons: ["amount_too_high", "criterion_wrong", "not_interesting"],
  },
];

type MeasuredFeedback = SignalFeedbackCounts & { total: number; useful: number };

function usefulShareMeasured(counts: SignalFeedbackCounts | null): counts is MeasuredFeedback {
  return counts != null && counts.total != null && counts.useful != null;
}

/** Part d'« Utile » parmi les retours ; « non mesuré » sans mesure. */
export function formatUsefulShare(counts: SignalFeedbackCounts | null): string {
  return usefulShareMeasured(counts) ? maskedShare(counts.useful, counts.total) : NOT_MEASURED;
}

/**
 * Retours « Utile » / « Pas pertinent » des comptes sur la bande d'écart au marché et sur les points à
 * vérifier, sur 90 jours. Les « point faux » ont leur ligne ici : la page « Qualité » lit le rapport de
 * qualité du catalogue, elle n'a pas de file pour des retours de personnes.
 */
function SignalFeedbackCard({ summary }: { summary: SaleSignalFeedbackSummary | null }) {
  const lines = (signal: SaleSignal, reasons: string[]) => {
    const counts = summary?.signals[signal] ?? null;
    return [
      countLine("Retours", counts?.total ?? null),
      {
        label: "Part d’« Utile »",
        text: formatUsefulShare(counts),
        measured: usefulShareMeasured(counts),
      },
      countLine("Comptes distincts", counts?.accounts ?? null),
      ...reasons.map((reason) =>
        countLine(
          SALE_SIGNAL_REASON_LABELS[reason as keyof typeof SALE_SIGNAL_REASON_LABELS],
          counts?.reasons[reason] ?? null,
        ),
      ),
    ];
  };
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Retours sur les signaux d’une vente" />
      <p className="mt-1 text-sm text-brand-navy/70">
        « Utile » ou « Pas pertinent », cliqué par un compte connecté sous la bande d’écart au
        marché, sous la liste des points à vérifier ou sous le repère Pépite, avec un motif choisi
        dans une liste (aucun texte libre). {summary?.windowDays ?? 90} derniers jours,
        administrateurs exclus.
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {FEEDBACK_SIGNALS.map(({ signal, label, reasons }) => (
          <div key={signal} data-signal={signal}>
            <h3 className="text-sm font-semibold text-brand-navy">{label}</h3>
            <CountList lines={lines(signal, reasons)} />
            {signal === "pepite" ? (
              <RuleVersionsLine versions={summary?.signals.pepite.ruleVersions ?? {}} />
            ) : null}
          </div>
        ))}
      </div>
    </AdminPanel>
  );
}

/**
 * Retours « Repère Pépite » par version de la règle de la vente (ligne actuelle, pas la version en vigueur
 * au moment du retour). Sert à ne pas mêler les retours de la règle v1 et de la v2 à son ouverture.
 */
function RuleVersionsLine({ versions }: { versions: Record<string, number> }) {
  const entries = Object.entries(versions).sort(([left], [right]) => left.localeCompare(right));
  if (!entries.length) return null;
  return (
    <p className="mt-2 text-xs text-brand-navy/70" data-testid="pepite-rule-versions">
      Par version de la règle :{" "}
      {entries.map(([version, total]) => `${version} ${formatCount(total)}`).join(" · ")}
    </p>
  );
}

/** Part en pourcentage entier, ou « non mesuré » (une valeur inconnue, un dénominateur nul). */
export function formatShare(numerator: number | null, denominator: number | null): string {
  const share = measurableShare(numerator, denominator);
  return share ? maskedShare(...share) : NOT_MEASURED;
}

/**
 * Activation, définie sans le quota de déblocages (qui valait 0 pendant l'essai) : parmi les comptes
 * créés dans la fenêtre, ceux qui ont ouvert une fiche en détail, posé un favori ou créé une alerte.
 */
function ActivationCard({ activation }: { activation: AdminActivation | null }) {
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Activation des nouveaux comptes" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Un compte est activé quand, depuis sa création, il a ouvert une fiche en détail, posé un
        favori ou créé une alerte. Cette définition ne dépend pas du quota de déblocages. Comptes
        créés dans la fenêtre, administrateurs exclus.
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {[7, 30].map((days) => {
          const window = activation?.windows.find((entry) => entry.days === days);
          const lines = [
            countLine("Comptes créés", window?.signups ?? null),
            countLine("dont adresse confirmée", window?.confirmed ?? null),
            countLine("Comptes activés", window?.activated ?? null),
            shareLine(
              "Part des comptes confirmés qui sont activés",
              window?.activated ?? null,
              window?.confirmed ?? null,
            ),
            countLine("ont ouvert une fiche en détail", window?.openedDetail ?? null),
            countLine("ont posé un favori", window?.addedFavorite ?? null),
            countLine("ont créé une alerte", window?.createdAlert ?? null),
          ];
          return (
            <div key={days} data-activation-window={days}>
              <h3 className="text-sm font-semibold text-brand-navy">{days} jours</h3>
              <CountList lines={lines} />
            </div>
          );
        })}
      </div>
    </AdminPanel>
  );
}

/**
 * Comptes Découverte, mois de Paris par mois : ceux qui ont pris leur déblocage gratuit (une vente en
 * tout) et ceux qui ont payé au moins un achat à l'unité, avec le nombre de ces achats
 * (`admin_pilotage_discovery_unlocks`). Les parts ont pour dénominateur les comptes Découverte
 * d'aujourd'hui.
 */
function DiscoveryUnlocksCard({ discoveryUnlocks }: { discoveryUnlocks: DiscoveryUnlocks | null }) {
  const discovery = discoveryUnlocks?.discoveryAccounts ?? null;
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Comptes Découverte : déblocage gratuit et achats à l’unité" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Parmi les comptes Découverte (adresse confirmée, sans accès Analyse) : ceux qui ont pris
        leur déblocage gratuit dans le mois de Paris, et ceux qui ont payé au moins une vente à
        l’unité. Un achat remboursé ou contesté n’est pas compté. Le nombre de comptes Découverte
        est celui d’aujourd’hui pour les deux mois. Administrateurs exclus.
      </p>
      <p className="mt-2 text-sm">
        <span className="text-brand-navy/70">Comptes Découverte aujourd’hui : </span>
        <span className="font-semibold tabular-nums">{formatCount(discovery)}</span>
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {(discoveryUnlocks?.months ?? [null, null]).map((month, index) => {
          const lines = [
            countLine("ont pris leur déblocage gratuit", month?.unlockedFree ?? null),
            shareLine(
              "Part des comptes Découverte ayant pris leur déblocage gratuit",
              month?.unlockedFree ?? null,
              discovery,
            ),
            countLine("ont acheté au moins une vente", month?.purchasedOne ?? null),
            shareLine(
              "Part des comptes Découverte ayant acheté",
              month?.purchasedOne ?? null,
              discovery,
            ),
            countLine(
              "Achats payés (comptes encore Découverte aujourd’hui)",
              month?.purchases ?? null,
            ),
          ];
          return (
            <div key={index} data-discovery-month={index === 0 ? "current" : "previous"}>
              <h3 className="text-sm font-semibold text-brand-navy">
                {index === 0 ? "Mois en cours (depuis le 1er)" : "Mois précédent"}
                {month?.monthStart ? ` · ${formatDate(month.monthStart)}` : ""}
              </h3>
              <CountList lines={lines} />
            </div>
          );
        })}
      </div>
    </AdminPanel>
  );
}

/**
 * Paiements et accès payants (`admin_pilotage_billing`), tous les comptes sauf les administrateurs :
 * achats à l'unité, déblocages gratuits et par crédit, nouveaux abonnements et résiliations demandées sur
 * les 30 derniers jours complets de Paris, hors aujourd'hui, abonnements Analyse à cet instant. Le serveur
 * a déjà masqué les petits nombres ; aucune part n'est calculée ici.
 */
function BillingCard({ billing }: { billing: AdminBillingPilotage | null }) {
  const last30Days = billing?.last30Days;
  const subscriptions = billing?.subscriptions;
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Paiements et accès payants" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Tous les comptes, administrateurs exclus. Des nombres seulement, aucun montant : les euros
        sont dans Stripe, qui reste la référence. Le serveur ne transmet aucune valeur de 0 à{" "}
        {PILOTAGE_MASK_BELOW - 1}, ni, parmi les 30 derniers jours ou parmi les abonnements à cet
        instant, celle dont la différence avec les autres lignes en redonnerait une : elles
        s’affichent « {SERVER_MASKED} ». Rapprocher les résiliations demandées des résiliations
        programmées, ou cette carte des autres, peut encore redonner un petit nombre.
      </p>
      <div className="mt-4" data-billing-last-30-days>
        <h3 className="text-sm font-semibold text-brand-navy">{FULL_DAYS_WINDOW}</h3>
        <CountList
          lines={[
            countLine("Achats à l’unité payés", last30Days?.purchasesPaid ?? null),
            countLine("dont vente débloquée", last30Days?.purchasesPaidUnlocked ?? null, true),
            countLine(
              "dont crédit pour une autre vente",
              last30Days?.purchasesPaidCredit ?? null,
              true,
            ),
            countLine("Payés puis remboursés", last30Days?.purchasesRefunded ?? null),
            countLine(
              "Payés puis contestés (litige en cours)",
              last30Days?.purchasesDisputed ?? null,
            ),
            countLine("Payés puis litige perdu", last30Days?.purchasesDisputeLost ?? null),
            countLine("Paiements démarrés (tous états)", last30Days?.purchasesStarted ?? null),
            countLine("Déblocages gratuits", last30Days?.unlocksFree ?? null),
            countLine("Déblocages par crédit", last30Days?.unlocksCredit ?? null),
            countLine("Nouveaux abonnements Analyse", last30Days?.subscriptionsStarted ?? null),
            countLine("Résiliations demandées", last30Days?.cancellationsRequested ?? null),
          ]}
        />
      </div>
      <div className="mt-5 border-t border-brand-navy/10 pt-4" data-billing-subscriptions>
        <h3 className="text-sm font-semibold text-brand-navy">Abonnements Analyse à cet instant</h3>
        <CountList
          lines={[
            countLine("Abonnements Stripe avec accès ouvert", subscriptions?.active ?? null),
            countLine("dont résiliation programmée", subscriptions?.cancelScheduled ?? null, true),
            countLine("En impayé", subscriptions?.pastDue ?? null),
            countLine("Suspendus", subscriptions?.paused ?? null),
            countLine("En essai", subscriptions?.trialing ?? null),
            countLine(
              "Accès accordés à la main (hors Stripe)",
              subscriptions?.manualGrants ?? null,
            ),
          ]}
        />
      </div>
      <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-brand-navy/70">
        <li>
          Un achat compte dans la fenêtre de son paiement, selon son état d’aujourd’hui : remboursé,
          contesté ou perdu, il n’est plus parmi les payés (un litige gagné l’y remet). Un paiement
          démarré est une réservation faite avant la page de paiement de Stripe, payée ou non.
        </li>
        <li>
          « Avec accès ouvert » compte aussi l’essai et l’impayé encore dans son délai de grâce.
          L’essai est fermé : un nombre affiché pour « En essai » est une anomalie à vérifier dans
          Stripe. « Suspendus » regroupe les abonnements suspendus, incomplets (premier paiement non
          confirmé), impayés définitifs (relances épuisées) et suspendus par un litige.
        </li>
        <li>
          Nouveaux abonnements et résiliations demandées sont approximatifs : la base ne garde que
          l’état actuel de chaque abonnement (un réabonnement efface la demande précédente). Un
          abonnement dont le premier paiement n’a jamais abouti n’est pas un nouvel abonnement. Une
          résiliation demandée est datée par la demande, que l’accès soit déjà fermé ou court
          jusqu’à la fin de la période payée. Un compte supprimé emporte ses achats ; un compte de
          test qui n’est pas administrateur est compté.
        </li>
      </ul>
    </AdminPanel>
  );
}

const DOSSIER_AI_OPERATION_NAMES: Record<keyof AdminDossierAiTokens, string> = {
  dossier_question: "« Interroger le dossier »",
  listing_gaps: "« Ce que l’annonce ne dit pas »",
};

/** Une opération de la carte « Lecture par IA des dossiers » : son total, puis une ligne par issue. */
type DossierAiSection<C extends Record<string, DossierAiCount>> = {
  title: string;
  total: string;
  lines: { [K in Exclude<keyof C, "total">]: string };
};

const DOSSIER_QUESTION_SECTION: DossierAiSection<
  AdminDossierAiPilotage["last30Days"]["dossier_question"]
> = {
  title: `${DOSSIER_AI_OPERATION_NAMES.dossier_question} (questions sur les pièces)`,
  total: "Questions envoyées",
  lines: {
    served: "dont réponse rendue",
    no_documents: "dont aucune pièce lisible",
    invalid_question: "dont question vide, trop courte ou trop longue",
    no_access: "dont compte sans accès à la vente",
    quota_reached: "dont plafond du jour atteint",
    not_configured: "dont fonction coupée (pas de clé)",
    failed: "dont échec (panne du modèle ou du site)",
  },
};

const LISTING_GAPS_SECTION: DossierAiSection<AdminDossierAiPilotage["last30Days"]["listing_gaps"]> =
  {
    title: `${DOSSIER_AI_OPERATION_NAMES.listing_gaps} (comparaison de l’annonce aux pièces)`,
    total: "Comparaisons demandées",
    lines: {
      served: "dont calculée et rendue",
      served_cached: "dont rendue depuis le résultat gardé",
      withheld: "dont retenue par nos contrôles",
      pending: "dont lecture des pièces pas encore faite",
      excluded: "dont vente exclue de la lecture automatique",
      no_documents: "dont aucune pièce lue ou aucun point relevé",
      quota_reached: "dont plafond du jour atteint",
      not_configured: "dont fonction coupée (pas de clé)",
      failed: "dont échec (panne du modèle ou du site)",
    },
  };

function dossierAiLines<C extends Record<string, DossierAiCount>>(
  section: DossierAiSection<C>,
  counts: C | null,
): CountLine[] {
  return [
    countLine(section.total, counts?.total ?? null),
    ...Object.entries<string>(section.lines).map(([outcome, label]) =>
      countLine(label, counts?.[outcome] ?? null, true),
    ),
  ];
}

/**
 * Demandes aux deux lectures par IA de la fiche (`admin_pilotage_dossier_ai_requests`) sur les 30 derniers
 * jours complets de Paris, hors aujourd'hui, administrateurs exclus. Le serveur a déjà masqué les petits
 * nombres ; aucune part n'est calculée ici.
 */
function DossierAiCard({ dossierAi }: { dossierAi: AdminDossierAiPilotage | null }) {
  const last30Days = dossierAi?.last30Days;
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Lecture par IA des dossiers" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Les demandes des {FULL_DAYS_WINDOW}, selon leur issue, administrateurs exclus. Le décompte
        est sans identifiant : ni compte, ni vente, ni texte. Le serveur ne transmet aucune valeur
        de 0 à {PILOTAGE_MASK_BELOW - 1}, ni celle dont la différence avec le total ou les autres
        issues en redonnerait une : elles s’affichent « {SERVER_MASKED} ».
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        <div data-dossier-ai="dossier_question">
          <h3 className="text-sm font-semibold text-brand-navy">
            {DOSSIER_QUESTION_SECTION.title}
          </h3>
          <CountList
            lines={dossierAiLines(DOSSIER_QUESTION_SECTION, last30Days?.dossier_question ?? null)}
          />
        </div>
        <div data-dossier-ai="listing_gaps">
          <h3 className="text-sm font-semibold text-brand-navy">{LISTING_GAPS_SECTION.title}</h3>
          <CountList
            lines={dossierAiLines(LISTING_GAPS_SECTION, last30Days?.listing_gaps ?? null)}
          />
        </div>
      </div>
      <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-brand-navy/70">
        <li>
          Une question compte une fois par envoi. « Réponse rendue » comprend « les pièces ne
          permettent pas de répondre », y compris quand nos contrôles ont retenu la réponse du
          modèle. Une question illisible est comptée avant la lecture de la vente, même introuvable.
          Une question n’est pas comptée quand le compte n’est pas connecté, quand elle est lisible
          et que la vente est introuvable, ou quand la limite de questions à la minute l’arrête.
        </li>
        <li>
          La comparaison est demandée à l’ouverture de la fiche par un compte qui y a accès (offre
          Analyse ou vente débloquée) : une même personne qui revient sur la fiche compte à chaque
          fois. L’aperçu montré aux autres comptes n’est pas compté.
        </li>
        <li>
          Le décompte commence à la mise en ligne de cette mesure : tant qu’elle a moins de 30
          jours, les nombres sont exacts mais partiels. Chaque jour est conservé 90 jours.
        </li>
      </ul>
    </AdminPanel>
  );
}

const TOKEN_COLUMNS: Array<{ key: keyof DossierAiTokenCounts; label: string }> = [
  { key: "input", label: "Entrée" },
  { key: "output", label: "Sortie" },
  { key: "cacheRead", label: "Cache lu" },
  { key: "cacheWrite", label: "Cache écrit" },
];
const COST_FORMAT = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "USD" });

/**
 * Jetons des deux lectures par IA sur 30 jours, par opération et modèle. Ni total, ni modèle masqué nommé : l'un
 * ou l'autre redonnerait un nombre d'appels que la carte des demandes masque.
 */
function DossierAiTokensCard({ tokens }: { tokens: AdminDossierAiTokens | null }) {
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Jetons des lectures par IA" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Les jetons cumulés des {FULL_DAYS_WINDOW}, par opération et modèle, administrateurs compris.
        L’entrée ne comprend pas le cache. Un modèle de 0 à {PILOTAGE_MASK_BELOW - 1} appels n’est
        pas affiché ; une opération dont aucun modèle n’atteint {PILOTAGE_MASK_BELOW} appels
        s’affiche « {SERVER_MASKED} ». Le coût est estimé en dollars au tarif public du modèle,
        relevé à la main le {formatDate(DOSSIER_AI_PRICES_READ_ON)}. L’estimation est basse : un
        appel resté sans réponse n’est pas compté. La facture du fournisseur fait foi.
      </p>
      {tokens ? (
        <div
          role="region"
          aria-label="Jetons par opération et modèle"
          tabIndex={0}
          className="mt-4 overflow-x-auto"
        >
          <table
            className="w-full min-w-[44rem] text-left text-sm whitespace-nowrap"
            data-testid="dossier-ai-tokens"
          >
            <thead className="text-xs text-brand-navy/70">
              <tr>
                <th className="py-1 pr-4 font-medium">Opération</th>
                <th className="py-1 pr-4 font-medium">Modèle</th>
                {TOKEN_COLUMNS.map((column) => (
                  <th key={column.key} className="py-1 pl-4 text-right font-medium">
                    {column.label}
                  </th>
                ))}
                <th className="py-1 pl-4 text-right font-medium">Coût estimé</th>
              </tr>
            </thead>
            <tbody>
              <DossierAiTokenRows operation="dossier_question" usages={tokens.dossier_question} />
              <DossierAiTokenRows operation="listing_gaps" usages={tokens.listing_gaps} />
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-4 text-sm text-brand-navy/70" data-testid="dossier-ai-tokens-empty">
          {NOT_MEASURED}
        </p>
      )}
    </AdminPanel>
  );
}

function DossierAiTokenRows({
  operation,
  usages,
}: {
  operation: keyof AdminDossierAiTokens;
  usages: AdminDossierAiTokens[keyof AdminDossierAiTokens];
}) {
  const name = DOSSIER_AI_OPERATION_NAMES[operation];
  if (usages === MASKED_COUNT) {
    return (
      <tr className="border-t border-brand-navy/10">
        <td className="py-1 pr-4">{name}</td>
        <td colSpan={2 + TOKEN_COLUMNS.length} className="py-1 pr-4 text-brand-navy/70">
          {SERVER_MASKED}
        </td>
      </tr>
    );
  }
  return usages.map((usage) => (
    <tr key={usage.model} className="border-t border-brand-navy/10">
      <td className="py-1 pr-4">{name}</td>
      <td className="py-1 pr-4">{usage.model}</td>
      {TOKEN_COLUMNS.map((column) => (
        <td key={column.key} className="py-1 pl-4 text-right tabular-nums">
          {formatInteger(usage[column.key])}
        </td>
      ))}
      <td className="py-1 pl-4 text-right tabular-nums">
        {usage.costUsd === null ? "tarif inconnu" : COST_FORMAT.format(usage.costUsd)}
      </td>
    </tr>
  ));
}

/**
 * Personnes qui ont accepté un entretien : date de leur accord, profil déclaré et adresse du compte.
 * Chargée seulement quand l'administrateur la demande (elle porte des adresses email), lecture seule.
 */
function OfferOpeningInterviewees() {
  const [shown, setShown] = useState(false);
  const query = useQuery({
    queryKey: ["admin-offer-opening-interviewees"],
    queryFn: fetchAdminOfferOpeningInterviewees,
    enabled: shown,
    staleTime: 60_000,
  });
  const profileLabel = (profile: string | null) =>
    SURVEY_PROFILES.find((entry) => entry.key === profile)?.label ?? "Profil non renseigné";
  return (
    <div className="mt-4 border-t border-brand-navy/10 pt-4">
      <h3 className="text-sm font-semibold text-brand-navy">
        Personnes ayant accepté un entretien
      </h3>
      <p className="mt-1 text-sm text-brand-navy/70">
        Liste en lecture seule, réservée à l’administrateur : elle sert à proposer un entretien à
        ceux qui l’ont accepté (case non cochée par défaut). Une personne qui retire sa demande
        disparaît de la liste.
      </p>
      {shown ? null : (
        <button
          type="button"
          onClick={() => setShown(true)}
          className="mt-2 rounded-md border border-brand-navy/20 px-3 py-1.5 text-sm font-semibold text-brand-navy hover:bg-brand-navy/5"
        >
          Afficher la liste
        </button>
      )}
      {shown && query.isPending ? (
        <p className="mt-2 text-sm text-brand-navy/70">Chargement de la liste…</p>
      ) : null}
      {shown && query.isError ? (
        <p role="alert" className="mt-2 text-sm text-red-800">
          {queryErrorMessage(query.error, "La liste n’a pas pu être chargée.")}
        </p>
      ) : null}
      {query.data ? (
        query.data.interviewees.length === 0 ? (
          <p className="mt-2 text-sm text-brand-navy/70">
            {query.data.total == null ? NOT_MEASURED : "Personne n’a encore accepté d’entretien."}
          </p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="interviewees">
              <thead className="text-xs text-brand-navy/70">
                <tr>
                  <th className="py-1 pr-4 font-medium">Accord donné le</th>
                  <th className="py-1 pr-4 font-medium">Profil</th>
                  <th className="py-1 font-medium">Adresse email</th>
                </tr>
              </thead>
              <tbody>
                {query.data.interviewees.map((person) => (
                  <tr
                    key={`${person.email}-${person.consentedAt}`}
                    className="border-t border-brand-navy/10"
                  >
                    <td className="py-1 pr-4 tabular-nums">
                      {formatShortDateTime(person.consentedAt)}
                    </td>
                    <td className="py-1 pr-4">{profileLabel(person.profile)}</td>
                    <td className="py-1">{person.email}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {query.data.total != null && query.data.total > query.data.interviewees.length ? (
              <p className="mt-2 text-xs text-brand-navy/70">
                {query.data.interviewees.length} personnes affichées sur {query.data.total}.
              </p>
            ) : null}
          </div>
        )
      ) : null}
    </div>
  );
}

const SURVEY_PROFILES: Array<{ key: keyof OfferOpeningSurveySummary["profiles"]; label: string }> =
  [
    { key: "particulier", label: "Particulier" },
    { key: "marchand_de_biens", label: "Marchand de biens" },
    { key: "avocat", label: "Avocat" },
    { key: "autre", label: "Autre" },
    { key: "unanswered", label: "Profil non renseigné" },
  ];

/** Médiane d'un repère de prix : « non mesuré », « moins de N réponses » ou le montant. */
export function formatSurveyMedian(
  price: { answers: number | null; medianEur: number | null },
  minAnswers: number,
): string {
  if (price.answers == null) return NOT_MEASURED;
  if (price.medianEur == null) return `moins de ${minAnswers} réponses`;
  return formatPrice(price.medianEur);
}

/**
 * Réponses du questionnaire de la liste d'attente : répartition par profil, médiane des deux repères de prix
 * (masquée sous 10 réponses) et acceptants d'un entretien. Les prix sont déclaratifs, donnés par des personnes
 * qui se sont inscrites elles-mêmes : ils ne disent pas ce qu'elles paieraient.
 */
function OfferOpeningSurveyCard({ summary }: { summary: OfferOpeningSurveySummary | null }) {
  const minAnswers = summary?.minMedianAnswers ?? 10;
  const lines = [
    { label: "Réponses au questionnaire", text: formatCount(summary?.answered ?? null) },
    ...SURVEY_PROFILES.map(({ key, label }) => ({
      label,
      text: formatCount(summary?.profiles[key] ?? null),
    })),
    {
      label: "Médiane du prix jugé trop cher",
      text: summary ? formatSurveyMedian(summary.priceTooExpensive, minAnswers) : NOT_MEASURED,
    },
    {
      label: "Médiane du prix jugé bon marché",
      text: summary ? formatSurveyMedian(summary.priceCheap, minAnswers) : NOT_MEASURED,
    },
    {
      label: "Ont accepté un entretien",
      text: formatCount(summary?.interviewAccepted ?? null),
    },
  ];
  return (
    <AdminPanel className="mt-6 p-5">
      <AdminSectionHeading title="Questionnaire de la liste d’attente" />
      <p className="mt-1 text-sm text-brand-navy/70">
        Réponses facultatives de ceux qui ont demandé à être prévenus de l’ouverture de l’offre
        Analyse. Les prix sont déclaratifs et viennent de personnes qui se sont inscrites
        elles-mêmes : ils ne mesurent pas une intention d’achat. Administrateurs exclus.
      </p>
      <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {lines.map((line) => (
          <div key={line.label} className="flex items-baseline justify-between gap-3">
            <dt className="text-brand-navy/70">{line.label}</dt>
            <dd
              className={`tabular-nums ${
                line.text === NOT_MEASURED ? "text-xs text-brand-navy/70" : "font-semibold"
              }`}
            >
              {line.text}
            </dd>
          </div>
        ))}
      </dl>
      <OfferOpeningInterviewees />
    </AdminPanel>
  );
}

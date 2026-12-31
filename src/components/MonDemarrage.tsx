"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import Circle from "lucide-react/dist/esm/icons/circle.js";
import CircleCheck from "lucide-react/dist/esm/icons/circle-check.js";
import X from "lucide-react/dist/esm/icons/x.js";
import { useFeeRegimes } from "@/components/FeeRegimesProvider";
import { SaleRemindersToggle } from "@/components/SaleRemindersToggle";
import { useAuth } from "@/hooks/use-auth";
import { useNotificationPreferencesQuery } from "@/hooks/use-notification-preferences";
import { readRecentFavorites } from "@/lib/favorite-lookups";
import { saleDetailPath } from "@/lib/navigation";
import * as queryKeys from "@/lib/query-keys";
import {
  START_FAVORITES_LIMIT,
  readStartCardClosed,
  startComplete,
  startProgress,
  startSteps,
  writeStartCardClosed,
} from "@/lib/start-checklist";

// Le plafond n'existe que pour les ventes dont un régime de frais est ouvert : le texte le dit avec
// les termes et les ventes de ces régimes (« enchère plafond ou offre plafond »). Écrit en toutes
// lettres pour que la page des favoris n'embarque pas le vocabulaire des régimes ; `MonDemarrage.test`
// vérifie qu'il reste égal à `ceilingScopeNoteText()` (régimes ouverts par défaut). Sous un
// `FeeRegimesProvider`, la page serveur qui a lu `CEILING_FEE_REGIMES_OPEN` passe la note composée
// avec les régimes réellement ouverts, qui remplace celle-ci.
const CEILING_SCOPE_NOTE =
  "Le plafond (enchère plafond ou offre plafond) n’existe que pour les ventes au tribunal, ventes notariales à la bougie et ventes notariales interactives ; le statut vaut pour tous vos favoris.";

function StepMark({ done }: { done: boolean }) {
  return (
    <>
      {done ? (
        <CircleCheck className="mt-1 size-4 shrink-0 text-success" aria-hidden />
      ) : (
        <Circle className="mt-1 size-4 shrink-0 text-ink-soft" aria-hidden />
      )}
      <span className="sr-only">{done ? "Fait : " : "À faire : "}</span>
    </>
  );
}

/**
 * « Mon démarrage » : trois lignes cochables pour un compte connecté, sur `/sales` et `/favoris`,
 * tant qu'elles ne sont pas toutes faites et que la carte n'a pas été fermée. Tout se déduit des
 * données existantes (favoris, « Mon dossier », consentement aux rappels d'audience) : aucune table
 * en plus. La fermeture est mémorisée par compte dans le navigateur. Rien ne s'affiche tant que les
 * lectures ne sont pas revenues, et rien en cas d'échec : une aide qui se trompe vaut moins que pas
 * d'aide. Sur téléphone, la carte tient en une ligne, dépliable au toucher.
 */
export function MonDemarrage({ className = "" }: { className?: string }) {
  const { user, loading } = useAuth();
  const scopeNote = useFeeRegimes()?.scopeNote ?? CEILING_SCOPE_NOTE;
  const userId = user?.id ?? null;
  // Fermeture lue dans le navigateur après l'affichage : tant qu'elle n'est pas lue, la carte reste cachée.
  const [stored, setStored] = useState<{ userId: string | null; closed: boolean }>({
    userId: null,
    closed: false,
  });
  const [unfolded, setUnfolded] = useState(false);
  useEffect(() => {
    setUnfolded(false);
    if (userId) setStored({ userId, closed: readStartCardClosed(userId) });
  }, [userId]);
  const closed = stored.userId !== userId || stored.closed;
  const active = Boolean(userId) && !loading && !closed;

  const favoritesQuery = useQuery({
    queryKey: queryKeys.accountStart(userId),
    queryFn: async () => startProgress(await readRecentFavorites(userId!, START_FAVORITES_LIMIT)),
    enabled: active,
    // Un dossier rempli sur une fiche doit se voir au retour sur la liste : relue à chaque affichage.
    staleTime: 0,
    retry: false,
  });
  const preferencesQuery = useNotificationPreferencesQuery(userId, { enabled: active });

  const progress = favoritesQuery.data;
  const preferencesSettled = preferencesQuery.isSuccess || preferencesQuery.isError;
  if (!active || !userId || !progress || !preferencesSettled) return null;

  const steps = startSteps(progress, {
    // Sans réponse des préférences, la ligne du rappel n'est pas proposée.
    available: preferencesQuery.data?.saleRemindersAvailable === true,
    enabled: preferencesQuery.data?.preferences.saleRemindersEnabled === true,
  });
  if (startComplete(steps)) return null;

  const doneCount = steps.filter((step) => step.done).length;
  const status = (id: "follow" | "dossier" | "reminder") =>
    steps.find((step) => step.id === id)?.done ?? false;

  return (
    <section
      aria-labelledby="mon-demarrage-title"
      data-testid="mon-demarrage"
      className={`border-y border-rule py-3 md:py-8 ${className}`}
    >
      <div className="flex items-center justify-between gap-3 md:items-start">
        <h2 id="mon-demarrage-title" className="title-row">
          Mon démarrage
        </h2>
        <button
          type="button"
          aria-expanded={unfolded}
          aria-controls="mon-demarrage-etapes"
          aria-describedby="mon-demarrage-title"
          onClick={() => setUnfolded((value) => !value)}
          className="text-action ml-auto md:hidden"
        >
          {unfolded ? "Replier" : `${doneCount} sur ${steps.length} : voir`}
        </button>
        <button
          type="button"
          aria-label="Fermer « Mon démarrage »"
          onClick={() => {
            writeStartCardClosed(userId);
            setStored({ userId, closed: true });
          }}
          className="-m-2 grid size-11 shrink-0 place-items-center text-ink-soft hover:text-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      {/* Repliée par CSS, pas retirée : au-dessus de `md`, les étapes sont toujours visibles. */}
      <ul
        id="mon-demarrage-etapes"
        className={`${unfolded ? "" : "max-md:hidden"} mt-6 grid gap-x-16 gap-y-6 max-md:pb-5 md:auto-cols-fr md:grid-flow-col`}
      >
        <li className="flex items-start gap-3">
          <StepMark done={status("follow")} />
          <div>
            <p className="font-semibold">Ajouter une vente aux favoris</p>
            {status("follow") ? null : (
              <p className="text-ink-soft">Touchez le cœur sur une annonce du catalogue.</p>
            )}
          </div>
        </li>

        <li className="flex items-start gap-3">
          <StepMark done={status("dossier")} />
          <div>
            <p className="font-semibold">Noter mon statut ou mon plafond</p>
            {status("dossier") ? null : (
              <>
                <p className="text-ink-soft">
                  {progress.followed
                    ? `Dans « Mon dossier », sur la fiche d’un de vos favoris. ${scopeNote}`
                    : `Ajoutez d’abord une vente à vos favoris : « Mon dossier » s’ouvre sur sa fiche. ${scopeNote}`}
                </p>
                {progress.followed && progress.dossierSaleId ? (
                  <Link
                    href={`${saleDetailPath(progress.dossierSaleId)}#mon-dossier`}
                    className="text-action"
                  >
                    Ouvrir « Mon dossier »
                  </Link>
                ) : null}
              </>
            )}
          </div>
        </li>

        {steps.some((step) => step.id === "reminder") ? (
          <li className="flex items-start gap-3">
            <StepMark done={status("reminder")} />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Recevoir un rappel d’audience</p>
              <SaleRemindersToggle
                userId={userId}
                className="mt-1 flex items-center justify-between gap-6 text-ink-soft"
              />
            </div>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

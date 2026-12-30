"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { InvestorProfileLoadError } from "@/components/InvestorProfileLoadError";
import { SplitSection } from "@/components/SplitSection";
import { Button } from "@/components/ui/primitives";
import { useHasAnalysisAccess } from "@/hooks/use-has-analysis-access";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import { saveExcludedPoints } from "@/lib/client-api";
import {
  EXCLUDED_POINT_LABELS,
  EXCLUDED_POINTS,
  EXCLUDED_POINTS_ANCHOR,
  excludedPointsInOrder,
  type ExcludedPoint,
} from "@/lib/excluded-points-list";
import * as queryKeys from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { userMessage } from "@/lib/user-messages";
import { cn } from "@/lib/utils";

const INTRO =
  "Cochez ce que vous ne voulez pas dans un bien : chaque fiche vous indique ce que l’annonce et les pièces en disent. Immojudis n’en tire aucun avis sur la vente.";
const NOTE = "Vos alertes email n’en tiennent pas compte. Ces choix ne sont visibles que de vous.";

/**
 * « Mes points à écarter » (`/compte`) : sept cases, enregistrées sur la ligne du profil
 * d'investisseur, à part de ses hypothèses (`PATCH /api/investor-profile`). Réservé à l'offre
 * Analyse : sans elle, le bloc dit ce que l'offre permet, et les points déjà enregistrés restent
 * affichés et peuvent être effacés.
 */
export function ExcludedPointsForm({ userId }: { userId: string }) {
  const headingId = useId();
  const { profile, loading, failed, retry, retrying } = useInvestorProfile(userId);
  const hasAnalysisAccess = useHasAnalysisAccess(userId);
  const saved = profile?.excludedPoints ?? [];
  return (
    <div id={EXCLUDED_POINTS_ANCHOR} className="scroll-mt-2">
      <SplitSection id={headingId} title="Mes points à écarter" compact>
        {loading ? (
          <p role="status" className="text-ink-soft">
            Chargement de vos points à écarter…
          </p>
        ) : failed ? (
          <InvestorProfileLoadError
            message="Vos points à écarter n’ont pas pu être chargés."
            retry={retry}
            retrying={retrying}
          />
        ) : (
          <PointsFields
            key={saved.join(",")}
            userId={userId}
            headingId={headingId}
            saved={saved}
            hasAnalysisAccess={hasAnalysisAccess}
          />
        )}
      </SplitSection>
    </div>
  );
}

function PointsFields({
  userId,
  headingId,
  saved,
  hasAnalysisAccess,
}: {
  userId: string;
  headingId: string;
  saved: ExcludedPoint[];
  /** `undefined` tant que l'offre du compte n'est pas connue : rien ne s'enregistre. */
  hasAnalysisAccess: boolean | undefined;
}) {
  const queryClient = useQueryClient();
  const introId = useId();
  const [checked, setChecked] = useState<ExcludedPoint[]>(saved);
  const locked = hasAnalysisAccess !== true;
  const choice = excludedPointsInOrder(checked);
  const unchanged = choice.join(",") === saved.join(",");
  const save = useMutation({
    mutationFn: (excludedPoints: ExcludedPoint[]) =>
      saveExcludedPoints({ data: { excludedPoints } }),
    onSuccess: (response, excludedPoints) => {
      queryClient.setQueryData(queryKeys.investorProfile(userId), response);
      toast.success(
        excludedPoints.length
          ? "Vos points à écarter sont enregistrés."
          : "Vos points à écarter sont effacés.",
      );
    },
    onError: (failure: unknown) =>
      toast.error(userMessage(failure, "Impossible d’enregistrer vos points à écarter.")),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || unchanged || save.isPending) return;
    save.mutate(choice);
  }

  if (hasAnalysisAccess === false) {
    return (
      <>
        <p className="text-ink-soft">
          Réservé à l’offre Analyse : cochez ce que vous ne voulez pas dans un bien, chaque fiche
          vous indique ce que l’annonce et les pièces en disent.
        </p>
        <Link href="/offres" className="text-action mt-3">
          Voir l’offre Analyse
        </Link>
        {saved.length ? (
          <>
            <p className="mt-6 font-semibold">Points enregistrés</p>
            <ul className="mt-2 divide-y divide-rule border-y border-rule">
              {saved.map((key) => (
                <li key={key} className="py-3">
                  {EXCLUDED_POINT_LABELS[key]}
                </li>
              ))}
            </ul>
            <Button
              variant="danger"
              className="mt-6"
              disabled={save.isPending}
              onClick={() => {
                if (window.confirm("Effacer vos points à écarter ?")) save.mutate([]);
              }}
            >
              Effacer mes points à écarter
            </Button>
          </>
        ) : null}
      </>
    );
  }

  return (
    <form onSubmit={submit} noValidate aria-busy={save.isPending}>
      <fieldset disabled={locked} aria-labelledby={headingId} aria-describedby={introId}>
        <p id={introId} className="text-ink-soft">
          {INTRO}
        </p>
        <ul className="mt-6 grid gap-x-10 border-b border-rule sm:grid-cols-2">
          {EXCLUDED_POINTS.map((key) => (
            <li key={key} className="border-t border-rule">
              <label
                className={cn(
                  "flex min-h-13 items-center gap-3 py-2",
                  locked ? "cursor-not-allowed text-ink-soft" : "cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  checked={checked.includes(key)}
                  onChange={(event) =>
                    setChecked((current) =>
                      event.target.checked
                        ? [...current, key]
                        : current.filter((item) => item !== key),
                    )
                  }
                  className="h-5 w-5 shrink-0 accent-[var(--gold)]"
                />
                <span>{EXCLUDED_POINT_LABELS[key]}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <p className="mt-4 text-sm leading-relaxed text-ink-soft">{NOTE}</p>
      <Button type="submit" className="mt-6" disabled={locked || unchanged || save.isPending}>
        {save.isPending ? "Enregistrement…" : "Enregistrer mes points à écarter"}
      </Button>
    </form>
  );
}

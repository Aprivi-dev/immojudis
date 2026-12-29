"use client";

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
  "Cochez ce que vous ne voulez pas dans un bien. Sur chaque fiche, nous indiquons ce que l’annonce et les pièces en disent. Ce sont vos choix : Immojudis n’en tire aucun avis sur la vente.";
const NOTE =
  "Vos alertes email n’en tiennent pas compte : elles signalent toujours toutes les ventes qui répondent à leurs critères. Ces choix ne sont visibles que de vous.";

/**
 * « Mes points à écarter » (`/compte`) : sept cases, enregistrées sur la ligne du profil
 * d'investisseur, à part de ses hypothèses (`PATCH /api/investor-profile`). Réservé à l'offre
 * Analyse : sans elle, le bloc reste visible, grisé, et les points déjà cochés restent affichés et
 * peuvent être effacés.
 */
export function ExcludedPointsForm({ userId }: { userId: string }) {
  const headingId = useId();
  const { profile, loading, failed, retry, retrying } = useInvestorProfile(userId);
  const hasAnalysisAccess = useHasAnalysisAccess(userId);
  const saved = profile?.excludedPoints ?? [];
  return (
    <div id={EXCLUDED_POINTS_ANCHOR} className="scroll-mt-24">
      <SplitSection id={headingId} title="Mes points à écarter" className="py-10 lg:py-14">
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
  const reservedId = useId();
  const [checked, setChecked] = useState<ExcludedPoint[]>(saved);
  const locked = hasAnalysisAccess !== true;
  const reserved = hasAnalysisAccess === false;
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

  return (
    <form onSubmit={submit} noValidate aria-busy={save.isPending}>
      <fieldset
        disabled={locked}
        aria-labelledby={headingId}
        aria-describedby={reserved ? `${introId} ${reservedId}` : introId}
      >
        <p id={introId} className="text-ink-soft">
          {INTRO}
        </p>
        {reserved ? (
          <p id={reservedId} className="mt-3 font-semibold">
            Réservé à l’offre Analyse.
          </p>
        ) : null}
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
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={locked || unchanged || save.isPending}>
          {save.isPending ? "Enregistrement…" : "Enregistrer mes points à écarter"}
        </Button>
        {reserved && saved.length ? (
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => {
              if (window.confirm("Effacer vos points à écarter ?")) save.mutate([]);
            }}
          >
            Effacer mes points à écarter
          </Button>
        ) : null}
      </div>
    </form>
  );
}

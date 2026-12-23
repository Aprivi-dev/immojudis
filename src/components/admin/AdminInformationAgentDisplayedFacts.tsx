"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { REVIEW_QUERY_KEY } from "@/components/admin/information-agent-queries";
import type {
  DisplayedReplyFact,
  ReplyFactPreview,
} from "@/lib/admin-information-agent-displayed-facts";
import { withdrawAdminDisplayedReplyFact } from "@/lib/client-api/admin-displayed-reply-facts";
import { formatNumericDate } from "@/lib/format/dates";
import { saleDetailPath } from "@/lib/navigation";
import { toast } from "@/lib/toast";

/** Visites et DPE affichés sur les fiches des abonnés, chacun avec « Retirer de la fiche ». */
export function DisplayedReplyFacts({ items }: { items: DisplayedReplyFact[] | null | undefined }) {
  const queryClient = useQueryClient();
  const withdraw = useMutation({
    mutationFn: withdrawAdminDisplayedReplyFact,
    onSuccess: () => toast.success("Information retirée de la fiche."),
    onError: (error) => toast.error(queryErrorMessage(error, "Retrait de la fiche impossible")),
    // Refus compris : l'information a pu changer depuis l'affichage de la liste.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: REVIEW_QUERY_KEY }),
  });
  if (items === null) {
    return (
      <p role="alert" className="border-b bg-amber-50/60 px-5 py-3 text-sm text-amber-950">
        Visites et DPE affichés sur les fiches : liste indisponible.
      </p>
    );
  }
  if (!items?.length) return null;
  return (
    <section aria-labelledby="displayed-replies-title" className="border-b px-5 py-4">
      <h3 id="displayed-replies-title" className="text-sm font-semibold">
        Visites et DPE affichés sur les fiches ({items.length})
      </h3>
      <p className="mt-1 text-xs text-brand-navy/70">
        Le retrait est définitif : l’information ne pourra plus être acceptée depuis ce message.
        Elle n’apparaît plus à l’ouverture de la fiche ; une fiche déjà ouverte peut la montrer
        jusqu’à son rechargement. Aucune opposition n’est enregistrée ; votre compte et la date du
        retrait sont gardés.
      </p>
      <ul className="mt-2 divide-y text-sm">
        {items.map((item) => (
          <li
            key={item.factId}
            className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="min-w-0">
              <p className="break-words">{item.sentence}</p>
              <p className="mt-1 text-xs text-ink-soft">
                <Link href={saleDetailPath(item.saleId)} className="underline">
                  Vente {item.saleId.slice(0, 8)}
                </Link>
                {item.acceptedAt ? ` · acceptée le ${formatNumericDate(item.acceptedAt)}` : ""}
              </p>
            </div>
            <button
              type="button"
              className="admin-button-secondary shrink-0"
              disabled={withdraw.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    "Retirer définitivement cette information de la fiche ? Elle ne pourra plus être acceptée depuis ce message. Une fiche déjà ouverte peut encore la montrer jusqu’à son rechargement. Aucune opposition n’est enregistrée.",
                  )
                ) {
                  withdraw.mutate(item.factId);
                }
              }}
            >
              Retirer de la fiche
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Avant d'accepter une visite ou un DPE : la phrase exacte de la fiche, et les mises en garde d'une visite. */
export function ReplyFactPreviewNote({
  factKey,
  preview,
  namedPersonConfirmed,
  onNamedPersonConfirmed,
}: {
  factKey: string;
  preview: ReplyFactPreview | null;
  namedPersonConfirmed: boolean;
  onNamedPersonConfirmed: (confirmed: boolean) => void;
}) {
  if (!preview) {
    return (
      <p role="alert" className="mt-3 text-xs font-medium text-red-700">
        Aperçu de la fiche indisponible : rechargez la page avant d’accepter.
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50/60 p-3 text-xs text-brand-navy">
      <p className="font-semibold">Texte affiché sur la fiche</p>
      <p className="mt-1 break-words text-sm">
        {preview.sentence ??
          "Rien : la valeur est illisible, vient d’une pièce que la fiche ne cite pas, ou le contact s’est opposé."}
      </p>
      {factKey === "visit_information" && preview.sentence ? (
        <p className="mt-2 font-medium text-amber-900">
          Ce texte sera affiché tel quel aux abonnés. Refusez-le s’il cite une personne (occupant,
          propriétaire, avocat, commissaire de justice), une adresse email, un téléphone ou un code
          d’accès.
        </p>
      ) : null}
      {preview.namesPerson ? (
        <label className="mt-2 flex items-start gap-2 font-medium text-red-800">
          <input
            type="checkbox"
            checked={namedPersonConfirmed}
            onChange={(event) => onNamedPersonConfirmed(event.target.checked)}
          />
          Ce texte semble citer une personne. Je confirme qu’il ne cite personne ou qu’il peut être
          affiché tel quel.
        </label>
      ) : null}
    </div>
  );
}

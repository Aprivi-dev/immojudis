"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { REVIEW_QUERY_KEY } from "@/components/admin/information-agent-queries";
import type {
  DisplayedReplyFact,
  ReplyFactPreview,
  WithdrawnVisit,
} from "@/lib/admin-information-agent-displayed-facts";
import { withdrawAdminDisplayedReplyFact } from "@/lib/client-api/admin-displayed-reply-facts";
import { formatNumericDate } from "@/lib/format/dates";
import { saleDetailPath } from "@/lib/navigation";
import { toast } from "@/lib/toast";

/** Retrait définitif d'une information acceptée, puis relecture des listes. */
function useWithdrawReplyFact(done: string, failed: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: withdrawAdminDisplayedReplyFact,
    onSuccess: () => toast.success(done),
    onError: (error) => toast.error(queryErrorMessage(error, failed)),
    // Refus compris : l'information a pu changer depuis l'affichage de la liste.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: REVIEW_QUERY_KEY }),
  });
}

/** Liste d'informations par vente, avec un geste sur chacune. `items` nul : la lecture a échoué, l'écran le dit. */
function SaleFactSection<T extends { factId: string; saleId: string }>({
  titleId,
  title,
  unavailable,
  help,
  items,
  toRow,
  button,
}: {
  titleId: string;
  title: string;
  unavailable: string;
  help: string;
  items: T[] | null | undefined;
  toRow: (item: T) => { text: string; date: string | null };
  button: { label: string; className: string; disabled: boolean; onClick: (id: string) => void };
}) {
  if (items === null) {
    return (
      <p role="alert" className="border-b bg-warning-tint px-5 py-3 text-sm text-warning">
        {unavailable}
      </p>
    );
  }
  if (!items?.length) return null;
  return (
    <section aria-labelledby={titleId} className="border-b px-5 py-4">
      <h3 id={titleId} className="text-sm font-semibold">
        {title} ({items.length})
      </h3>
      <p className="mt-1 text-xs text-brand-navy/70">{help}</p>
      <ul className="mt-2 divide-y text-sm">
        {items.map((item) => {
          const row = toRow(item);
          return (
            <li
              key={item.factId}
              className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0">
                <p className="break-words">{row.text}</p>
                <p className="mt-1 text-xs text-ink-soft">
                  <Link href={saleDetailPath(item.saleId)} className="underline">
                    Vente {item.saleId.slice(0, 8)}
                  </Link>
                  {row.date ? ` · ${row.date}` : ""}
                </p>
              </div>
              <button
                type="button"
                className={`${button.className} shrink-0`}
                disabled={button.disabled}
                onClick={() => button.onClick(item.factId)}
              >
                {button.label}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Visites publiées sans relecture que la fiche ne montre plus : une personne vérifie, puis classe. */
export function WithdrawnVisits({ items }: { items: WithdrawnVisit[] | null | undefined }) {
  const settle = useWithdrawReplyFact("Visite classée.", "Classement impossible");
  return (
    <SaleFactSection
      titleId="withdrawn-visits-title"
      title="Visites retirées automatiquement des fiches, à vérifier"
      unavailable="Visites retirées des fiches : liste indisponible."
      help="Publiées sans relecture, elles ont quitté la fiche parce qu’un message a été reçu depuis pour la vente, ou parce que les visites de l’annonce ont changé. Lisez ce message : s’il donne une visite, acceptez-la ci-dessous. Sinon, classez ; la visite ne reviendra pas sur la fiche."
      items={items}
      toRow={(item) => ({
        text: `Visite ${item.slots}`,
        date: `publiée le ${formatNumericDate(item.publishedAt)}`,
      })}
      button={{
        label: "Classer",
        className: "admin-button-secondary",
        disabled: settle.isPending,
        onClick: (factId) => settle.mutate(factId),
      }}
    />
  );
}

/** Visites et DPE affichés sur les fiches des abonnés, chacun avec « Retirer de la fiche ». */
export function DisplayedReplyFacts({ items }: { items: DisplayedReplyFact[] | null | undefined }) {
  const withdraw = useWithdrawReplyFact(
    "Information retirée de la fiche.",
    "Retrait de la fiche impossible",
  );
  return (
    <SaleFactSection
      titleId="displayed-replies-title"
      title="Visites et DPE affichés sur les fiches"
      unavailable="Visites et DPE affichés sur les fiches : liste indisponible."
      help="Le retrait est définitif : l’information ne pourra plus être acceptée depuis ce message. Elle n’apparaît plus à l’ouverture de la fiche ; une fiche déjà ouverte peut la montrer jusqu’à son rechargement. Aucune opposition n’est enregistrée ; votre compte et la date du retrait sont gardés."
      items={items}
      toRow={(item) => ({
        text: item.sentence,
        date: item.acceptedAt ? `acceptée le ${formatNumericDate(item.acceptedAt)}` : null,
      })}
      button={{
        label: "Retirer de la fiche",
        className: "admin-button-danger",
        disabled: withdraw.isPending,
        onClick: (factId) => {
          if (
            window.confirm(
              "Retirer définitivement cette information de la fiche ? Elle ne pourra plus être acceptée depuis ce message. Une fiche déjà ouverte peut encore la montrer jusqu’à son rechargement. Aucune opposition n’est enregistrée.",
            )
          ) {
            withdraw.mutate(factId);
          }
        },
      }}
    />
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
      <p role="alert" className="mt-3 text-xs font-medium text-danger">
        Aperçu de la fiche indisponible : rechargez la page avant d’accepter.
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-warning/25 bg-warning-tint p-3 text-xs text-brand-navy">
      <p className="font-semibold">Texte affiché sur la fiche</p>
      <p className="mt-1 break-words text-sm">
        {preview.sentence ??
          "Rien : la valeur est illisible, vient d’une pièce que la fiche ne cite pas, ou le contact s’est opposé."}
      </p>
      {factKey === "visit_information" && preview.sentence ? (
        <p className="mt-2 font-medium text-warning">
          Ce texte sera affiché tel quel aux abonnés. Refusez-le s’il cite une personne (occupant,
          propriétaire, avocat, commissaire de justice), une adresse email, un téléphone ou un code
          d’accès.
        </p>
      ) : null}
      {preview.namesPerson ? (
        <label className="mt-2 flex items-start gap-2 font-medium text-danger">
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

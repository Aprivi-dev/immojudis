"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import { disablePropertyReportShare, fetchPropertyReportShareLinks } from "@/lib/client-api";
import { formatDate } from "@/lib/format/dates";
import type { PropertyReportShareLinksResponse } from "@/lib/property-reports";
import * as queryKeys from "@/lib/query-keys";
import { userMessage } from "@/lib/user-messages";

/**
 * « Mes liens de partage » : les liens actifs du compte, avec ou sans offre, pour les couper. Rien du
 * rapport n'y figure, ni son adresse (seule l'empreinte du jeton est gardée). Sans lien, rien.
 * `fallbackFocus` reçoit le focus quand le dernier lien part avec la section.
 */
export function AccountShareLinks({
  userId,
  fallbackFocus,
}: {
  userId: string;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.propertyReportShareLinks(userId);
  const linksQuery = useQuery({ queryKey, queryFn: fetchPropertyReportShareLinks });
  const links = linksQuery.data?.links ?? [];
  // Une relecture qui échoue après une première lecture réussie laisse la liste affichée.
  const loadFailed = linksQuery.isLoadingError;
  const heading = useRef<HTMLHeadingElement>(null);
  const focusPending = useRef(false);
  const [announcement, setAnnouncement] = useState("");

  const disableMutation = useMutation({
    mutationFn: (reportId: string) =>
      disablePropertyReportShare({ reportId }).then(
        () => reportId,
        (error: unknown) => {
          // Rapport supprimé ailleurs : son lien ne fonctionne déjà plus, la ligne part aussi.
          if ((error as { status?: unknown } | null)?.status === 404) return reportId;
          throw error;
        },
      ),
    onMutate: () => setAnnouncement(""),
    onSuccess: (reportId) => {
      focusPending.current = true;
      queryClient.setQueryData<PropertyReportShareLinksResponse>(queryKey, (current) =>
        current ? { links: current.links.filter((link) => link.id !== reportId) } : current,
      );
      // La fiche de la vente garde le rapport en cache, avec l'état de son lien.
      void queryClient.invalidateQueries({ queryKey: queryKeys.propertyReportsForUser(userId) });
      setAnnouncement("Lien désactivé.");
    },
  });

  useEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    (heading.current ?? fallbackFocus.current)?.focus();
  }, [linksQuery.data, fallbackFocus]);

  // La région d'annonce reste après le dernier lien : elle doit exister avant son message.
  if (!links.length && !announcement && !loadFailed) return null;

  return (
    <>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {links.length || loadFailed ? (
        <SplitSection
          id="acc-share-links"
          title="Mes liens de partage"
          headingRef={heading}
          className="py-10 lg:py-14"
        >
          {loadFailed ? (
            <LoadErrorNotice
              title="Vos liens de partage n’ont pas pu être chargés."
              onRetry={() => void linksQuery.refetch()}
              retrying={linksQuery.isFetching}
            />
          ) : (
            <>
              <p className="text-ink-soft">
                Ces liens ouvrent un rapport à toute personne qui les reçoit. Vous pouvez les
                désactiver à tout moment.
              </p>
              {disableMutation.isError ? (
                <p role="alert" className="mt-3 text-danger">
                  {userMessage(disableMutation.error, "Désactivation impossible")}
                </p>
              ) : null}
              <ul className="mt-6 divide-y divide-rule border-y border-rule">
                {links.map((link) => (
                  <li
                    key={link.id}
                    className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p id={`share-link-${link.id}`} className="font-semibold">
                        {link.title}
                      </p>
                      <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-soft">
                        <div className="flex gap-1">
                          <dt>Créé le</dt>
                          <dd>{formatDate(link.sharedAt, "—")}</dd>
                        </div>
                        {link.expiresAt ? (
                          <div className="flex gap-1">
                            <dt>Expire le</dt>
                            <dd>{formatDate(link.expiresAt, "—")}</dd>
                          </div>
                        ) : (
                          <div>
                            <dt className="sr-only">Échéance</dt>
                            <dd>Sans échéance</dd>
                          </div>
                        )}
                      </dl>
                    </div>
                    <button
                      type="button"
                      aria-describedby={`share-link-${link.id}`}
                      disabled={disableMutation.isPending}
                      onClick={() => disableMutation.mutate(link.id)}
                      className={buttonClasses({ className: "w-full shrink-0 sm:w-auto" })}
                    >
                      Désactiver le lien
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </SplitSection>
      ) : null}
    </>
  );
}

"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { AdminPill } from "@/components/admin/admin-pill";
import { missionsQuery } from "@/components/admin/information-agent-queries";
import {
  isMissionEditable,
  MISSION_DELIVERY_TONE_CLASS,
  missionDeliveryLabel,
  missionStatusLabel,
  missionThankYouLabel,
  missionTriggerLabel,
} from "@/components/admin/information-agent-missions-ui";
import { adminClampOffset } from "@/lib/admin-pagination";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { formatShortDateTime } from "@/lib/format/dates";
import type { InformationAgentMission } from "@/lib/information-agent/schemas";
import { saleDetailPath } from "@/lib/navigation";

/**
 * Onglet « Envois » : les missions et demandes, avec leur état. Ouvrir une ligne rend la main à
 * l'éditeur de l'onglet « À contacter » (`onOpenMission`), qui charge la fiche.
 */
export function AdminInformationAgentMissionsList({
  onOpenMission,
}: {
  onOpenMission: (mission: InformationAgentMission) => void;
}) {
  const [listOffset, setListOffset] = useState(0);
  const query = useQuery({
    ...missionsQuery(listOffset),
    placeholderData: keepPreviousData,
  });
  // Après traitement des dernières lignes d'une page, revient sur la dernière page non vide.
  useEffect(() => {
    const data = query.data;
    if (data && !data.missions.length && data.offset > 0) {
      setListOffset(adminClampOffset(data.offset, data.limit, data.total));
    }
  }, [query.data]);

  return (
    <section className="overflow-hidden rounded-xl border bg-white">
      <div className="p-5">
        <h2 className="text-sm font-semibold">Missions récentes</h2>
        <p className="mt-1 text-xs text-ink-soft">
          Brouillons, demandes envoyées et réponses. Un brouillon ou un échec se reprend dans
          l’onglet « À contacter » ; les autres s’ouvrent en lecture seule.
        </p>
        {query.isPending ? (
          <p className="mt-3 text-sm text-ink-soft">Chargement…</p>
        ) : query.error ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {queryErrorMessage(query.error, "Missions indisponibles")}
          </p>
        ) : query.data?.missions.length ? (
          <div className="mt-3 divide-y rounded-lg border">
            {query.data.missions.map((mission) => {
              const delivery = missionDeliveryLabel(mission.deliveryState);
              const thankYou = missionThankYouLabel(mission.thankYou);
              return (
                <div
                  key={mission.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm"
                >
                  <div className="min-w-0">
                    {mission.saleId ? (
                      <p className="truncate font-medium">
                        <Link
                          href={saleDetailPath(mission.saleId)}
                          className="underline-offset-2 hover:underline"
                        >
                          {mission.saleTitle || "Annonce sans titre"}
                        </Link>
                      </p>
                    ) : null}
                    <p
                      className={`truncate ${mission.saleId ? "text-xs text-brand-navy/70" : "font-medium"}`}
                    >
                      {mission.recipientEmail}
                    </p>
                    <p className="mt-0.5 text-xs text-brand-navy/50">
                      {missionStatusLabel(mission.status)}
                      {delivery ? (
                        <>
                          {" · "}
                          <span
                            className={`font-medium ${MISSION_DELIVERY_TONE_CLASS[delivery.tone]}`}
                          >
                            {delivery.text}
                          </span>
                        </>
                      ) : null}
                      {" · "}
                      {formatShortDateTime(mission.updatedAt)}
                    </p>
                    {delivery?.detail ? (
                      <p className="mt-0.5 text-xs text-ink-soft">
                        {delivery.text} : {delivery.detail}
                      </p>
                    ) : null}
                    {thankYou ? <p className="mt-0.5 text-xs text-ink-soft">{thankYou}</p> : null}
                    {mission.status === "failed" && mission.failureReason ? (
                      <p
                        className={`mt-0.5 line-clamp-2 text-xs ${
                          mission.sendOutcome === "unverified" ? "text-amber-900" : "text-red-800"
                        }`}
                      >
                        {mission.sendOutcome === "unverified" ? "À vérifier : " : ""}
                        {mission.failureReason}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    {/* Origine de la mission : le pilote automatique ou un administrateur. */}
                    <AdminPill tone={mission.trigger === "autopilot" ? "info" : "neutral"}>
                      {missionTriggerLabel(mission.trigger)}
                    </AdminPill>
                    {/* Un brouillon ou un échec se reprend ; tout autre statut s'ouvre en lecture seule
                      (seul le formulaire de réponse consignée reste actif pour envoyée / répondue). */}
                    <button
                      type="button"
                      className="admin-button-secondary"
                      onClick={() => onOpenMission(mission)}
                    >
                      {isMissionEditable(mission.status) ? "Reprendre" : "Ouvrir"}
                    </button>
                  </div>
                </div>
              );
            })}
            <AdminPagination
              label="missions récentes"
              offset={query.data.offset}
              limit={query.data.limit}
              total={query.data.total}
              shown={query.data.missions.length}
              busy={query.isFetching}
              onOffsetChange={setListOffset}
              className="!px-3"
            />
          </div>
        ) : (
          <p className="mt-3 text-sm text-ink-soft">Aucune mission.</p>
        )}
      </div>
    </section>
  );
}

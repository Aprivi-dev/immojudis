"use client";

import { useQuery } from "@tanstack/react-query";
import { AdminPanel, AdminSectionHeading } from "@/components/admin/AdminShell";
import type { WithheldSalesRow } from "@/lib/admin-withheld-sales";
import { apiRequest } from "@/lib/client-api-core";

export const WITHHELD_SALES_QUERY_KEY = "admin-withheld-sales";

/** Ventes masquées et annonces refusées, par source et par motif. Tout arrive mis en forme par le serveur. */
export function AdminWithheldSalesPanel() {
  const { data, isPending, isError } = useQuery({
    queryKey: [WITHHELD_SALES_QUERY_KEY],
    queryFn: () => apiRequest<{ rows: WithheldSalesRow[] }>("/api/admin/withheld-sales"),
    staleTime: 60_000,
  });

  return (
    <AdminPanel className="p-5">
      <AdminSectionHeading
        title="Ventes masquées et annonces refusées"
        description="Annonces refusées au dernier passage réussi de la source. Évolution par rapport au niveau habituel des sept jours précédents."
      />
      {isPending ? <p className="mt-3 text-sm text-ink-soft">Chargement…</p> : null}
      {isError ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          Comptes indisponibles. Réessayez avec Actualiser.
        </p>
      ) : null}
      {data && !data.rows.length ? (
        <p className="mt-3 text-sm text-ink-soft">Aucune vente masquée ni annonce refusée.</p>
      ) : null}
      {data?.rows.length ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="text-xs font-semibold text-ink-soft">
              <tr>
                <th>Source</th>
                <th>Motif</th>
                <th>Masquées</th>
                <th>Refusées</th>
                <th>Évolution</th>
                <th>Annonces</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-brand-navy/10">
              {data.rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row" className="py-2 pr-3 font-medium text-foreground">
                    {row.source}
                    <span className="block text-xs font-normal text-ink-soft">{row.collected}</span>
                  </th>
                  <td className="py-2 pr-3">{row.reason}</td>
                  <td className="py-2 pr-3 tabular-nums">{row.hidden}</td>
                  <td className="py-2 pr-3 tabular-nums">{row.refused}</td>
                  <td className="py-2 pr-3">{row.change}</td>
                  <td className="py-2">
                    {row.urls.map((url, index) => (
                      <a
                        key={url}
                        className="mr-2 underline"
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Annonce ${index + 1} : ${row.source}, ${row.reason}`}
                      >
                        {index + 1}
                      </a>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </AdminPanel>
  );
}

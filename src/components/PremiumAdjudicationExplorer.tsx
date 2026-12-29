"use client";

import dynamic from "next/dynamic";
import { useQuery } from "@tanstack/react-query";
import { BillingActions } from "@/components/BillingActions";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useHasHydrated } from "@/hooks/use-has-hydrated";
import { CourtAuctionSummaryTable } from "@/components/CourtAuctionSummaryTable";
import * as queryKeys from "@/lib/query-keys";

const loadBarometer = () => import("@/components/AdjudicationBarometer");

const AdjudicationBarometer = dynamic(
  () => loadBarometer().then((module) => module.AdjudicationBarometer),
  { ssr: false, loading: StatisticsLoading },
);

export function PremiumAdjudicationExplorer({
  selectedCourtCode = null,
}: {
  selectedCourtCode?: string | null;
} = {}) {
  const { session, loading: authLoading } = useAuth();
  const hydrated = useHasHydrated();
  const planQuery = useAccessPlanQuery(session?.user.id);
  const hasAccess = planQuery.data?.plan.hasAnalysisAccess === true;
  const statisticsQuery = useQuery({
    queryKey: queryKeys.adjudicationPriceStatisticsDirectory(session?.user.id),
    // Le baromètre et la lecture des prix (zod, schémas) arrivent avec la requête : un visiteur sans
    // accès ne les télécharge pas, et un fichier qui ne se charge pas est une erreur de la requête.
    queryFn: async () => {
      const [{ fetchAdjudicationPriceStatisticsDirectory }] = await Promise.all([
        import("@/lib/adjudication-price-statistics-client"),
        loadBarometer(),
      ]);
      return fetchAdjudicationPriceStatisticsDirectory();
    },
    enabled: Boolean(session) && hasAccess,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const data = statisticsQuery.data;

  return (
    <section
      id="adjudications-licitor"
      aria-labelledby="adjudications-licitor-title"
      className="scroll-mt-28 pb-14"
    >
      <h2 id="adjudications-licitor-title" className="title-section">
        Prix d’adjudication par tribunal
      </h2>
      <p className="mt-4 text-sm text-ink-soft">Résultats publiés · Offre Analyse</p>
      <p className="mt-6 max-w-3xl text-ink-soft">
        Les prix publiés par Licitor permettent de situer une vente par rapport aux résultats
        observés. Chaque chiffre porte sur un échantillon identifié, avec sa période et ses limites.
      </p>

      {authLoading || (session && planQuery.isLoading) ? (
        // Message de navigateur seulement : absent du HTML du serveur (voir `useHasHydrated`).
        hydrated ? (
          <p className="mt-6 text-ink-soft" role="status">
            Vérification de votre accès Analyse…
          </p>
        ) : (
          <div className="mt-6 h-5" aria-hidden />
        )
      ) : planQuery.isError ? (
        <div className="mt-8 border-y border-rule py-5" role="alert">
          Impossible de vérifier votre accès.{" "}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => void planQuery.refetch()}
          >
            Réessayer
          </button>
        </div>
      ) : !hasAccess ? (
        <div className="mt-8 max-w-3xl border-t border-rule pt-6">
          <p className="title-row">Les résultats chiffrés sont réservés à l’offre Analyse.</p>
          <p className="mt-3 text-ink-soft">
            Accédez aux prix médians, aux répartitions des résultats, aux comparaisons par type de
            bien et au tableau des tribunaux avec export CSV.
          </p>
          <BillingActions openingSource="statistics_page" className="mt-5" hideHelper />
        </div>
      ) : statisticsQuery.isLoading ? (
        <StatisticsLoading />
      ) : statisticsQuery.isError || !data ? (
        <div className="mt-8 border-y border-rule py-5" role="alert">
          Les résultats d’adjudication sont momentanément indisponibles.{" "}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => void statisticsQuery.refetch()}
          >
            Réessayer
          </button>
        </div>
      ) : (
        <AdjudicationBarometer
          key={selectedCourtCode ?? "national"}
          data={data}
          initialCourtCode={selectedCourtCode}
        />
      )}
      {hasAccess ? <CourtAuctionSummaryTable /> : null}
    </section>
  );
}

function StatisticsLoading() {
  return (
    <p className="mt-6 text-ink-soft" role="status">
      Chargement des résultats d’adjudication…
    </p>
  );
}

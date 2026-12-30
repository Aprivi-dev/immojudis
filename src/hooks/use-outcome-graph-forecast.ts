import { useQuery } from "@tanstack/react-query";
import { fetchOutcomeGraphForecast } from "@/lib/client-api";
import * as queryKeys from "@/lib/query-keys";

export function useOutcomeGraphForecast(saleId: string) {
  return useQuery({
    queryKey: queryKeys.outcomeGraph(saleId),
    queryFn: () => fetchOutcomeGraphForecast({ saleId }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export type OutcomeGraphForecastQuery = ReturnType<typeof useOutcomeGraphForecast>;

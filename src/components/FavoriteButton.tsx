import { useState } from "react";
import { useRouter } from "next/navigation";
import { loginPathWithRedirect } from "@/lib/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Heart from "lucide-react/dist/esm/icons/heart.js";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import * as queryKeys from "@/lib/query-keys";
import { toggleFavoriteSale, useFavoriteRemovalConfirmation } from "./favorite-removal";
import {
  FAVORITE_ADD_LABEL,
  FAVORITE_ANONYMOUS_TITLE,
  FAVORITE_REMOVE_LABEL,
} from "./favorite-feedback";

/**
 * Le cœur d'une vente hors des cartes (fiche, « Mes ventes »). Sans `listed`, il lit lui-même si la
 * vente est en favori.
 */
export function FavoriteButton({
  saleId,
  listed,
  className = "",
  compact = false,
}: {
  saleId: string;
  /** Ce que dit la liste des favoris déjà lue, seule source de l'état affiché : aucune lecture. */
  listed?: boolean;
  className?: string;
  compact?: boolean;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { confirmRemoval, dialog: removalDialog } = useFavoriteRemovalConfirmation();

  const favorite = useQuery({
    queryKey: queryKeys.favoriteStatus(user?.id ?? null, saleId),
    enabled: Boolean(user) && !loading && listed === undefined,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_favorites")
        .select("sale_id")
        .eq("user_id", user!.id)
        .eq("sale_id", saleId)
        .maybeSingle();
      if (error) throw error;
      return Boolean(data);
    },
  });
  const isFav = Boolean(user) && !loading && (listed ?? favorite.data === true);

  async function toggle() {
    if (loading || busy) return;
    if (!user) {
      const redirect =
        typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : "/sales";
      router.push(loginPathWithRedirect(redirect, { reason: "favori" }));
      return;
    }
    if (listed === undefined && (favorite.isPending || favorite.isError)) {
      void favorite.refetch();
      return;
    }
    setBusy(true);
    try {
      await toggleFavoriteSale({
        queryClient: qc,
        userId: user.id,
        saleId,
        favorite: isFav,
        confirmRemoval,
      });
    } finally {
      setBusy(false);
    }
  }

  const label = isFav ? FAVORITE_REMOVE_LABEL : FAVORITE_ADD_LABEL;
  const title = !user && !loading ? FAVORITE_ANONYMOUS_TITLE : label;

  return (
    <>
      {removalDialog}
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void toggle();
        }}
        disabled={busy || loading || (Boolean(user) && listed === undefined && favorite.isPending)}
        aria-pressed={isFav}
        aria-label={label}
        title={title}
        className={`${compact ? "inline-flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white text-brand-navy" : "liquid-panel-soft inline-flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-foreground"} transition hover:border-gold hover:text-gold-text disabled:opacity-50 ${className}`}
      >
        <Heart
          aria-hidden
          className={`${compact ? "h-5 w-5" : "h-3.5 w-3.5"} ${isFav ? "fill-red-500 text-red-500" : ""}`}
        />
        {!compact ? label : null}
      </button>
    </>
  );
}

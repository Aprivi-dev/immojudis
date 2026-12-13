import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Download from "lucide-react/dist/esm/icons/download.js";
import Save from "lucide-react/dist/esm/icons/save.js";
import Share2 from "lucide-react/dist/esm/icons/share-2.js";
import { toast } from "@/lib/toast";
import { reportShareNotice, shareIsExpired } from "@/lib/property-report/share-notice";
import { useRouter } from "next/navigation";
import { loginPathWithRedirect } from "@/lib/navigation";
import {
  disablePropertyReportShare,
  enablePropertyReportShare,
  exportPropertyReportPdf,
  fetchPropertyReports,
  savePropertyReport,
} from "@/lib/client-api";
import type { PropertyReportListResponse, SavedPropertyReport } from "@/lib/property-reports";
import type { ReportSimulation } from "@/lib/report-simulation";
import { useAuth } from "@/hooks/use-auth";
import { downloadBlob } from "@/lib/download-blob";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";

export function PropertyReportActions({
  saleId,
  simulation,
  requireSimulation = false,
  unlockedSale = false,
}: {
  saleId: string;
  simulation?: ReportSimulation;
  requireSimulation?: boolean;
  /**
   * Rapport d'une vente débloquée par le compte gratuit : le rapport de cette vente, sans le partage
   * par lien, qui reste à l'abonnement.
   */
  unlockedSale?: boolean;
}) {
  const { user, loading } = useAuth();
  return (
    <PropertyReportWorkspace
      key={`${user?.id ?? "anonymous"}:${saleId}`}
      saleId={saleId}
      user={user}
      loading={loading}
      simulation={simulation}
      requireSimulation={requireSimulation}
      unlockedSale={unlockedSale}
    />
  );
}

function PropertyReportWorkspace({
  saleId,
  user,
  loading,
  simulation,
  requireSimulation,
  unlockedSale,
}: {
  saleId: string;
  user: ReturnType<typeof useAuth>["user"];
  loading: boolean;
  simulation?: ReportSimulation;
  requireSimulation: boolean;
  unlockedSale: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const reportQueryKey = queryKeys.propertyReports(user?.id ?? "anonymous", saleId);
  // « Mes liens de partage » (Mon compte) garde la liste des liens du compte en cache.
  const refreshShareLinks = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.propertyReportShareLinks(user?.id) });

  const reportsQuery = useQuery({
    queryKey: reportQueryKey,
    queryFn: () => fetchPropertyReports({ saleId }),
    enabled: Boolean(user) && !loading,
    staleTime: 60_000,
  });

  const report = reportsQuery.data?.reports[0] ?? null;

  const saveMutation = useMutation({
    mutationFn: () =>
      savePropertyReport({
        data: {
          saleId,
          reportKind: "opportunity",
          ...(simulation ? { simulation } : {}),
        },
      }),
    onSuccess: (response) => {
      queryClient.setQueryData(reportQueryKey, {
        reports: [response.report],
        plan: response.plan,
      });
      toast.success("Rapport sauvegardé.");
    },
    onError: (error) => toast.error(userMessage(error)),
  });

  const savedReport = async () =>
    simulation || !report ? (await saveMutation.mutateAsync()).report : report;

  const shareMutation = useMutation({
    mutationFn: async () => enablePropertyReportShare({ reportId: (await savedReport()).id }),
    onSuccess: async (response) => {
      queryClient.setQueryData(reportQueryKey, {
        reports: [response.report],
        plan: response.plan,
      });
      refreshShareLinks();
      if (response.share.url) {
        try {
          await copyText(response.share.url);
          toast.success("Lien de partage copié.", {
            description: reportShareNotice(response.share.expiresAt),
            duration: 12_000,
          });
        } catch {
          // Le lien n'est montré qu'ici (seule son empreinte est gardée) : il est donc écrit dans le
          // message, à copier à la main, et le message reste jusqu'à sa fermeture.
          toast.success("Lien de partage créé. Copiez-le ci-dessous, il ne sera plus affiché.", {
            description: `${response.share.url} — ${reportShareNotice(response.share.expiresAt)}`,
            duration: Infinity,
            closeButton: true,
          });
        }
      } else {
        toast.success("Partage activé.");
      }
    },
    onError: (error) => toast.error(userMessage(error, "Partage impossible")),
  });

  const unshareMutation = useMutation({
    mutationFn: (current: SavedPropertyReport) =>
      disablePropertyReportShare({ reportId: current.id }),
    onSuccess: ({ reportId, share }) => {
      queryClient.setQueryData<PropertyReportListResponse>(reportQueryKey, (current) =>
        current
          ? {
              ...current,
              reports: current.reports.map((cached) =>
                cached.id === reportId
                  ? {
                      ...cached,
                      share_enabled: share.enabled,
                      shared_at: share.sharedAt,
                      share_expires_at: share.expiresAt,
                      share_view_count: share.viewCount,
                    }
                  : cached,
              ),
            }
          : current,
      );
      refreshShareLinks();
      toast.success("Lien de partage désactivé.");
    },
    onError: (error) => toast.error(userMessage(error, "Désactivation impossible")),
  });

  const exportMutation = useMutation({
    mutationFn: async () => exportPropertyReportPdf({ reportId: (await savedReport()).id }),
    onSuccess: ({ blob, filename }) => {
      downloadBlob(blob, filename);
      void queryClient.invalidateQueries({ queryKey: reportQueryKey });
      toast.success("PDF exporté.");
    },
    onError: (error) => toast.error(userMessage(error, "Export impossible")),
  });

  const requireUser = () => {
    if (loading) return false;
    if (user) return true;
    const redirect =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/sales";
    router.push(loginPathWithRedirect(redirect, { reason: "offre" }));
    return false;
  };

  // Seule l'empreinte du jeton est gardée : un lien actif ne peut pas être réaffiché, seulement
  // remplacé. On le dit avant, puisque le lien déjà envoyé cessera de fonctionner ; un lien échu ne
  // fonctionne déjà plus (son échéance ne recule pas) : rien à confirmer ni à désactiver.
  const shareLinkActive = Boolean(
    report?.share_enabled && !shareIsExpired(report.share_expires_at ?? null),
  );
  const share = () => {
    if (!requireUser()) return;
    if (shareLinkActive && !window.confirm(NEW_SHARE_LINK_CONFIRMATION)) return;
    shareMutation.mutate();
  };

  const awaitingSimulation = requireSimulation && !simulation;
  const saving = loading || awaitingSimulation || saveMutation.isPending;
  const exporting =
    loading || awaitingSimulation || exportMutation.isPending || saveMutation.isPending;
  const sharing =
    loading || awaitingSimulation || shareMutation.isPending || saveMutation.isPending;
  const unsharing = loading || unshareMutation.isPending;

  return (
    <div className="mt-3 grid gap-2 border-t border-border pt-3">
      {awaitingSimulation && (
        <p role="status" className="text-xs text-muted-foreground">
          Complétez le simulateur pour obtenir un scénario exportable.
        </p>
      )}
      <button
        type="button"
        onClick={() => {
          if (requireUser()) saveMutation.mutate();
        }}
        disabled={saving}
        className="flex min-h-10 w-full items-center justify-center gap-2 rounded-md border border-border bg-white px-3 py-2 text-xs font-semibold text-foreground transition-colors hover:border-gold/50 hover:text-gold-text disabled:opacity-50"
      >
        <Save className="h-4 w-4" />
        {report ? "Rapport sauvegardé" : "Sauvegarder le rapport"}
      </button>
      <button
        type="button"
        onClick={() => {
          if (requireUser()) exportMutation.mutate();
        }}
        disabled={exporting}
        className="flex min-h-10 w-full items-center justify-center gap-2 rounded-md bg-foreground px-3 py-2 text-xs font-semibold text-background transition-colors hover:bg-foreground/90 disabled:opacity-50"
      >
        <Download className="h-4 w-4" />
        {exportMutation.isPending ? "Export..." : "Export PDF"}
      </button>
      {unlockedSale ? null : (
        <button
          type="button"
          onClick={share}
          disabled={sharing}
          className="flex min-h-10 w-full items-center justify-center gap-2 rounded-md border border-border bg-white px-3 py-2 text-xs font-semibold text-foreground disabled:opacity-50"
        >
          <Share2 className="h-4 w-4" aria-hidden />
          {sharing
            ? "Création du lien…"
            : shareLinkActive
              ? "Générer un nouveau lien"
              : "Partager le rapport"}
        </button>
      )}
      {!unlockedSale && report && shareLinkActive ? (
        <button
          type="button"
          onClick={() => unshareMutation.mutate(report)}
          disabled={unsharing}
          className="min-h-10 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground underline underline-offset-4 disabled:opacity-50"
        >
          Désactiver le lien du rapport
        </button>
      ) : null}
    </div>
  );
}

const NEW_SHARE_LINK_CONFIRMATION =
  "Générer un nouveau lien ? L’ancien lien de ce rapport cessera de fonctionner.";

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

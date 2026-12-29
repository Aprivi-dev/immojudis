import { useMutation, useQueryClient } from "@tanstack/react-query";
import Check from "lucide-react/dist/esm/icons/check.js";
import Loader2 from "lucide-react/dist/esm/icons/loader-2.js";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.js";
import Trash2 from "lucide-react/dist/esm/icons/trash-2.js";
import { toast } from "@/lib/toast";
import Link from "next/link";
import { updateAlertNotification } from "@/lib/client-api";
import { AlertEmailRecapToggle } from "@/components/AlertEmailRecapToggle";
import { alertReasonLabel } from "@/lib/alert-reasons";
import { formatPercent } from "@/lib/format/numbers";
import { formatClock } from "@/lib/format/dates";
import { PARIS_TIME_ZONE } from "@/lib/paris-time";
import { cleanSaleTitle } from "@/lib/sale-title";
import type { AlertNotificationSummary } from "@/lib/alert-notifications";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";

export default function AlertNotificationPanel({
  mobile,
  userId,
  notifications,
  isLoading,
  isFetching,
  isError,
  onRefresh,
  onClose,
}: {
  mobile: boolean;
  userId: string;
  notifications: AlertNotificationSummary[];
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  onRefresh: () => unknown;
  onClose: () => void;
}) {
  const NOTIFICATION_QUERY_KEY = queryKeys.alertNotifications(userId);
  const queryClient = useQueryClient();
  const unreadCount = notifications.filter((notification) => !notification.readAt).length;

  async function restoreNotification(notificationId: string) {
    try {
      await updateAlertNotification({ notificationId, action: "restore" });
      await queryClient.invalidateQueries({ queryKey: NOTIFICATION_QUERY_KEY });
    } catch (error) {
      toast.error(userMessage(error, "Impossible de rétablir cette notification."));
    }
  }

  const updateMutation = useMutation({
    mutationFn: updateAlertNotification,
    onSuccess: async (_result, variables) => {
      await queryClient.invalidateQueries({ queryKey: NOTIFICATION_QUERY_KEY });
      if (variables.action === "dismiss") {
        toast("Notification masquée", {
          // Une action « Annuler » ne s'éteint pas d'elle-même au bout de 5 s (WCAG 2.2.1) : elle
          // reste jusqu'à ce qu'on la ferme. Un seul message à la fois (même identifiant).
          id: "alert-notification-dismissed",
          duration: Infinity,
          closeButton: true,
          action: {
            label: "Annuler",
            onClick: () => void restoreNotification(variables.notificationId),
          },
        });
      }
    },
    onError: (error) => toast.error(userMessage(error, "Action impossible")),
  });

  return (
    <div
      role="dialog"
      aria-label="Notifications d'alertes"
      className={
        mobile
          ? "mt-3 w-full overflow-hidden bg-surface text-left text-brand-navy"
          : "absolute right-0 top-full z-50 mt-4 w-[min(27rem,calc(100vw-2rem))] overflow-hidden bg-surface text-brand-navy shadow-xl"
      }
    >
      <div className="flex items-center justify-between border-b border-rule py-3 pr-3 pl-5">
        <div>
          <p className="title-row">Alertes</p>
          <p className="mt-0.5 text-sm text-ink-soft">{`${unreadCount} non lue${unreadCount > 1 ? "s" : ""}`}</p>
        </div>
        <button
          type="button"
          aria-label="Rafraîchir"
          onClick={() => void onRefresh()}
          className="inline-grid size-11 cursor-pointer place-items-center text-ink-soft transition-colors hover:text-brand-navy"
        >
          {isFetching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Un compte gratuit reçoit un récapitulatif par semaine, l'offre Analyse un par jour. */}
      <AlertEmailRecapToggle
        userId={userId}
        className="flex cursor-pointer items-start justify-between gap-5 border-b border-rule px-5 py-4 text-sm"
      />

      <div className="max-h-[28rem] overflow-y-auto">
        {isError ? (
          <p role="alert" className="px-5 py-7 text-danger">
            Notifications indisponibles. Utilisez « Rafraîchir » pour réessayer.
          </p>
        ) : isLoading ? (
          <div className="flex items-center gap-2 px-5 py-7 text-ink-soft">
            <Loader2 className="h-4 w-4 animate-spin" />
            Chargement
          </div>
        ) : notifications.length ? (
          notifications.map((notification) => (
            <NotificationItem
              key={notification.id}
              notification={notification}
              disabled={updateMutation.isPending}
              onOpen={() => onClose()}
              onRead={() =>
                updateMutation.mutate({
                  notificationId: notification.id,
                  action: notification.readAt ? "unread" : "read",
                })
              }
              onDismiss={() =>
                updateMutation.mutate({
                  notificationId: notification.id,
                  action: "dismiss",
                })
              }
            />
          ))
        ) : (
          <p className="px-5 py-7 leading-relaxed">
            Aucune nouvelle vente pour vos alertes pour le moment.
          </p>
        )}
      </div>
    </div>
  );
}

function NotificationItem({
  notification,
  disabled,
  onOpen,
  onRead,
  onDismiss,
}: {
  notification: AlertNotificationSummary;
  disabled: boolean;
  onOpen: () => void;
  onRead: () => void;
  onDismiss: () => void;
}) {
  const unread = !notification.readAt;
  const title = cleanSaleTitle(notification.saleTitle) || "Vente judiciaire";
  const location = [notification.city, notification.department].filter(Boolean).join(" · ");

  return (
    <div className="border-b border-rule last:border-b-0">
      <div className="grid grid-cols-[1fr_auto] gap-3 py-4 pr-3 pl-5">
        <Link href={`/sales/${notification.saleId}`} onClick={onOpen} className="min-w-0">
          <div className="flex min-w-0 items-center gap-2.5">
            {unread ? <span className="size-2.5 shrink-0 bg-gold" aria-hidden /> : null}
            <span className="truncate font-semibold">{title}</span>
          </div>
          <div className="mt-1 text-sm text-ink-soft">
            {notification.alertName}
            {location ? ` · ${location}` : ""}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold">
            {notification.reasons.slice(0, 2).map((reason) => (
              <span key={reason} className="text-gold-text">
                {alertReasonLabel(reason)}
              </span>
            ))}
            {notification.marketDiscountPct != null ? (
              <span className="text-success">
                {formatPercent(notification.marketDiscountPct)} sous la valeur estimée (base DVF)
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 text-sm text-ink-soft">
            {formatNotificationDate(notification.scheduledFor)}
          </div>
        </Link>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            aria-label={unread ? "Marquer comme lue" : "Marquer comme non lue"}
            disabled={disabled}
            onClick={onRead}
            className="inline-grid size-11 cursor-pointer place-items-center text-ink-soft transition-colors hover:text-brand-navy disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Masquer"
            disabled={disabled}
            onClick={onDismiss}
            className="inline-grid size-11 cursor-pointer place-items-center text-ink-soft transition-colors hover:text-brand-navy disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function formatNotificationDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  // « 5 nov. à 14 h 30 » : l'heure à la française, comme sur le reste du site.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("fr-FR", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: PARIS_TIME_ZONE,
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.day} ${parts.month} à ${formatClock(parts.hour, parts.minute)}`;
}

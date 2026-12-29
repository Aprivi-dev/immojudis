import { buttonClasses } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Bell from "lucide-react/dist/esm/icons/bell.js";
import { fetchAlertNotifications } from "@/lib/client-api";
import type { AlertNotificationSummary } from "@/lib/alert-notifications";
import * as queryKeys from "@/lib/query-keys";
import { isDesktopHeader, onOpenNotificationsRequest } from "@/lib/notification-center-events";
const AlertNotificationPanel = lazy(() => import("./AlertNotificationPanel"));

const EMPTY_NOTIFICATIONS: AlertNotificationSummary[] = [];

export function AlertNotificationCenter({
  mobile = false,
  openOnMount = false,
}: {
  mobile?: boolean;
  /** Ouvre le panneau dès l'affichage (menu mobile ouvert par l'action « Voir » d'un message). */
  openOnMount?: boolean;
}) {
  const { user, loading } = useAuth();
  if (loading || !user) return null;
  return (
    <AccountNotificationCenter
      key={user.id}
      userId={user.id}
      mobile={mobile}
      openOnMount={openOnMount}
    />
  );
}

function AccountNotificationCenter({
  mobile,
  userId,
  openOnMount,
}: {
  mobile: boolean;
  userId: string;
  openOnMount: boolean;
}) {
  const NOTIFICATION_QUERY_KEY = queryKeys.alertNotifications(userId);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(openOnMount);
  const notificationsQuery = useQuery({
    queryKey: NOTIFICATION_QUERY_KEY,
    queryFn: () => fetchAlertNotifications({ limit: 12 }),
    refetchInterval: open ? 30_000 : 120_000,
  });
  const notifications = notificationsQuery.data?.notifications ?? EMPTY_NOTIFICATIONS;
  const unreadCount = notifications.filter((notification) => !notification.readAt).length;
  const unreadLabel =
    unreadCount > 9 ? "plus de 9 non lues" : `${unreadCount} non lue${unreadCount > 1 ? "s" : ""}`;

  // L'action « Voir » d'un message ouvre la cloche. La cloche de la barre n'est affichée qu'à
  // partir de « lg » : en dessous, c'est celle du menu mobile (montée seulement menu ouvert).
  useEffect(
    () =>
      onOpenNotificationsRequest(() => {
        if (!mobile && !isDesktopHeader()) return;
        setOpen(true);
      }),
    [mobile],
  );

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      bellRef.current?.focus();
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={panelRef} className={mobile ? "relative w-full" : "relative"}>
      <button
        ref={bellRef}
        type="button"
        aria-label={unreadCount ? `Notifications, ${unreadLabel}` : "Notifications"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={
          mobile
            ? buttonClasses({ size: "lg", className: "relative w-full" })
            : "relative inline-grid size-11 cursor-pointer place-items-center rounded-full text-brand-navy transition-colors hover:text-gold-text"
        }
      >
        <Bell className="h-4 w-4" />
        {mobile ? <span>Notifications</span> : null}
        {unreadCount ? (
          <span
            className={cn(
              "grid h-5 min-w-5 place-items-center bg-gold px-1 text-xs font-semibold text-brand-navy",
              !mobile && "absolute top-0.5 right-0",
            )}
          >
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <Suspense fallback={<div role="status">Chargement des notifications…</div>}>
          <AlertNotificationPanel
            mobile={mobile}
            userId={userId}
            notifications={notifications}
            isError={notificationsQuery.isError}
            isLoading={notificationsQuery.isLoading}
            isFetching={notificationsQuery.isFetching}
            onRefresh={() => notificationsQuery.refetch()}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

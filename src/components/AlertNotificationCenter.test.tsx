// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/settings";
import { requestOpenNotifications } from "@/lib/notification-center-events";
import { AlertNotificationCenter } from "./AlertNotificationCenter";
import * as queryKeys from "@/lib/query-keys";
const state = vi.hoisted(() => ({
  userId: "first" as string | null,
  list: vi.fn(),
  preferences: vi.fn(),
  entitlements: vi.fn(),
  updatePreferences: vi.fn(),
  updateNotification: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: state.userId ? { id: state.userId } : null, loading: false }),
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: state.entitlements }));
vi.mock("@/lib/client-api", () => ({
  fetchAlertNotifications: state.list,
  fetchNotificationPreferences: state.preferences,
  updateAlertNotification: state.updateNotification,
  updateNotificationPreferences: state.updatePreferences,
}));
vi.mock("@/lib/toast", () => ({
  toast: Object.assign(state.toast, { error: vi.fn(), success: vi.fn() }),
}));
afterEach(cleanup);

const unreadNotification = {
  id: "n1",
  saleId: "sale-1",
  saleTitle: "Maison à Bordeaux",
  alertName: "Bordeaux",
  city: "Bordeaux",
  department: "33",
  reasons: [],
  marketDiscountPct: null,
  readAt: null,
  scheduledFor: "2026-10-19T08:00:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  state.userId = "first";
  state.list.mockResolvedValue({ notifications: [] });
  state.entitlements.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
  state.preferences.mockResolvedValue({ preferences: { alertEmailEnabled: true } });
});
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = () => (
    <QueryClientProvider client={client}>
      <AlertNotificationCenter />
    </QueryClientProvider>
  );
  return { ...render(view()), view, client };
}
describe("notification panel", () => {
  it("loads preferences only on opening and lets a Discovery account use the weekly email", async () => {
    setup();
    await waitFor(() => expect(state.list).toHaveBeenCalledOnce());
    expect(state.preferences).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    const checkbox = (await screen.findByRole("checkbox")) as HTMLInputElement;
    await waitFor(() => expect(state.preferences).toHaveBeenCalledOnce());
    await waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(checkbox.checked).toBe(true);
    expect(screen.getByText(/un email récapitulatif par semaine/)).toBeTruthy();
    expect(screen.queryByText(/réservés à Analyse/)).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("lets a Discovery account opt in from the settings, without pre-ticking the box", async () => {
    state.preferences.mockResolvedValue({ preferences: { alertEmailEnabled: false } });
    state.updatePreferences.mockResolvedValue({ preferences: { alertEmailEnabled: true } });
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    const checkbox = (await screen.findByRole("checkbox")) as HTMLInputElement;
    await waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(checkbox.checked).toBe(false);
    expect(
      screen.getByText("Cochez pour recevoir un email récapitulatif chaque semaine"),
    ).toBeTruthy();
    fireEvent.click(checkbox);
    await waitFor(() => expect(state.updatePreferences).toHaveBeenCalled());
    expect(state.updatePreferences.mock.calls[0][0]).toEqual({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly.version,
      consentSource: "settings",
    });
  });
  it("Échap ferme le panneau et rend le focus à la cloche", async () => {
    setup();
    const bell = screen.getByRole("button", { name: "Notifications" });
    fireEvent.click(bell);
    const checkbox = await screen.findByRole("checkbox");
    await waitFor(() => expect((checkbox as HTMLInputElement).disabled).toBe(false));
    checkbox.focus();
    fireEvent.keyDown(checkbox, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(bell);
  });
  it.each([
    [1, "Notifications, 1 non lue"],
    [3, "Notifications, 3 non lues"],
    [12, "Notifications, plus de 9 non lues"],
  ])("%i non lue(s) : la cloche s'annonce « %s »", async (count, name) => {
    state.list.mockResolvedValue({
      notifications: [
        { ...unreadNotification, id: "lue", readAt: "2026-10-20T08:00:00Z" },
        ...Array.from({ length: count }, (_, index) => ({
          ...unreadNotification,
          id: `n${index}`,
        })),
      ],
    });
    setup();
    expect(await screen.findByRole("button", { name })).toBeTruthy();
  });
  it("reports fetch errors without presenting an empty inbox", async () => {
    state.list.mockRejectedValue(new Error("offline"));
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    await screen.findByRole("alert");
    expect(screen.queryByText(/Aucune nouvelle vente/)).toBeNull();
    state.list.mockResolvedValue({ notifications: [] });
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await screen.findByText(/Aucune nouvelle vente/);
  });
  it("closes the previous account panel immediately on account change", async () => {
    const ui = setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    await screen.findByRole("dialog");
    state.userId = "second";
    ui.rerender(ui.view());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(ui.client.getQueryData(queryKeys.alertNotifications("second"))).toEqual({
        notifications: [],
      }),
    );
    state.userId = null;
    ui.rerender(ui.view());
    expect(screen.queryByRole("button", { name: "Notifications" })).toBeNull();
  });

  it("dit qu'aucune nouvelle vente ne correspond aux alertes quand la liste est vide", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    await screen.findByText("Aucune nouvelle vente pour vos alertes pour le moment.");
    expect(screen.getByRole("link", { name: "Voir mes alertes" }).getAttribute("href")).toBe(
      "/alertes",
    );
  });

  it("donne aux boutons de la cloche une cible de 44 px, espacée de 8 px", async () => {
    state.list.mockResolvedValue({ notifications: [unreadNotification] });
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    const read = await screen.findByRole("button", { name: "Marquer comme lue" });
    const hide = screen.getByRole("button", { name: "Masquer" });
    for (const button of [read, hide]) {
      expect(button.className).toContain("size-11");
      expect(button.className).not.toContain("h-8");
    }
    expect(read.parentElement).toBe(hide.parentElement);
    expect(read.parentElement!.className).toContain("gap-2");
  });

  it("propose « Annuler » après « Masquer » et rétablit la notification", async () => {
    state.list.mockResolvedValue({ notifications: [unreadNotification] });
    state.updateNotification.mockResolvedValue({ notification: unreadNotification });
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    fireEvent.click(await screen.findByRole("button", { name: "Masquer" }));
    await waitFor(() => expect(state.updateNotification).toHaveBeenCalled());
    expect(state.updateNotification.mock.calls[0][0]).toEqual({
      notificationId: "n1",
      action: "dismiss",
    });
    await waitFor(() => expect(state.toast).toHaveBeenCalled());
    const [message, options] = state.toast.mock.calls[0];
    expect(message).toBe("Notification masquée");
    expect(options.action.label).toBe("Annuler");
    options.action.onClick();
    await waitFor(() => expect(state.updateNotification).toHaveBeenCalledTimes(2));
    expect(state.updateNotification.mock.calls[1][0]).toEqual({
      notificationId: "n1",
      action: "restore",
    });
  });

  it("n'affiche pas « Annuler » après un simple « Marquer comme lue »", async () => {
    state.list.mockResolvedValue({ notifications: [unreadNotification] });
    state.updateNotification.mockResolvedValue({ notification: unreadNotification });
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    fireEvent.click(await screen.findByRole("button", { name: "Marquer comme lue" }));
    await waitFor(() => expect(state.updateNotification).toHaveBeenCalled());
    expect(state.toast).not.toHaveBeenCalled();
  });

  it("s'ouvre quand un message demande de voir les notifications", async () => {
    setup();
    await waitFor(() => expect(state.list).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => requestOpenNotifications());
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});

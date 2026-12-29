import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    { get: (_target, key) => (holder.client as Record<PropertyKey, unknown>)[key] },
  ),
}));

import { DEFERRED_EMAIL_JOBS, syncDeferredEmailAlert } from "@/lib/deferred-email-alert";
import { describeOperationalAlert } from "@/lib/operational-alert-labels";

const KEY = "emails.deferred.alert-notifications";
const MONDAY = new Date("2027-01-11T07:31:00.000Z");
const TUESDAY = new Date("2027-01-12T07:31:00.000Z");
const WEDNESDAY = new Date("2027-01-13T07:31:00.000Z");
let fake: FakeSupabase;
const install = (options: Parameters<typeof createFakeSupabase>[1] = {}) => {
  fake = createFakeSupabase({}, { primaryKeys: { operational_alerts: "alert_key" }, ...options });
  holder.client = fake.client;
};
const alert = (): FakeRow | undefined => fake.rows("operational_alerts", { alert_key: KEY })[0];

describe("syncDeferredEmailAlert", () => {
  beforeEach(() => install());

  it("rien n'est reporté : aucune alerte", async () => {
    await syncDeferredEmailAlert("alert-notifications", 0, MONDAY);
    expect(fake.rows("operational_alerts")).toEqual([]);
  });

  it("s'ouvre en avertissement avec un nombre seulement, se met à jour, puis se referme", async () => {
    await syncDeferredEmailAlert("alert-notifications", 10, MONDAY);
    expect(alert()).toMatchObject({
      category: "cron",
      severity: "warning",
      status: "open",
      details: { deferred_count: 10 },
      first_seen_at: MONDAY.toISOString(),
      notification_event: "opened",
      notification_status: "pending",
    });

    // Toujours ouverte : le détail suit, sans nouvelle notification.
    Object.assign(alert()!, { notification_status: "delivered" });
    await syncDeferredEmailAlert("alert-notifications", 4, TUESDAY);
    expect(alert()).toMatchObject({
      status: "open",
      details: { deferred_count: 4 },
      occurrence_count: 2,
      notification_status: "delivered",
    });

    await syncDeferredEmailAlert("alert-notifications", 0, WEDNESDAY);
    expect(alert()).toMatchObject({
      status: "resolved",
      resolved_at: WEDNESDAY.toISOString(),
      notification_event: "resolved",
      notification_status: "pending",
      notification_version: 2,
    });
    expect(fake.rows("operational_alerts")).toHaveLength(1);
  });

  it("se rouvre après une fermeture, à sa nouvelle date", async () => {
    await syncDeferredEmailAlert("alert-notifications", 10, MONDAY);
    await syncDeferredEmailAlert("alert-notifications", 0, TUESDAY);
    await syncDeferredEmailAlert("alert-notifications", 3, WEDNESDAY);
    expect(alert()).toMatchObject({
      status: "open",
      first_seen_at: MONDAY.toISOString(),
      reopened_at: WEDNESDAY.toISOString(),
      resolved_at: null,
      notification_event: "opened",
      notification_version: 3,
    });
  });

  it("une base en panne ne fait pas échouer l'envoi", async () => {
    install({
      results: {
        operational_alerts: { data: null, error: { code: "57014", message: "x" }, count: null },
      },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(syncDeferredEmailAlert("sale-results", 2, MONDAY)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it.each(DEFERRED_EMAIL_JOBS)("l'administration nomme les emails reportés de %s", (job) => {
    const { label, place } = describeOperationalAlert(`emails.deferred.${job}`);
    expect(label).toMatch(/^Emails reportés, limite d’envoi ou temps manquant : .+/);
    expect(place.href).toBe("/admin/settings");
  });
});

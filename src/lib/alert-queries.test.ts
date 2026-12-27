import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

/** Deux tables en mémoire, avec la clé étrangère de l'alerte vers sa zone. */
const db = vi.hoisted(() => ({
  user_alerts: [] as Row[],
  user_watched_zones: [] as Row[],
  zoneDeleteError: null as unknown,
  alertInsertError: null as unknown,
}));

vi.mock("./query-configuration", () => ({ assertCloudConfigured: () => true }));
vi.mock("@/integrations/supabase/lazy", () => ({
  getSupabase: async () => ({
    from(table: "user_alerts" | "user_watched_zones") {
      const filters: Array<[string, unknown]> = [];
      let action: "select" | "delete" | "insert" = "select";
      let inserted: Row | null = null;
      const run = () => {
        if (action === "insert") {
          const zoneId = inserted!.watched_zone_id;
          if (zoneId && !db.user_watched_zones.some((zone) => zone.id === zoneId)) {
            return { data: null, count: null, error: { code: "23503" } };
          }
          if (table === "user_alerts" && db.alertInsertError) {
            return { data: null, count: null, error: db.alertInsertError };
          }
          // Un seul nom de zone par compte.
          if (
            table === "user_watched_zones" &&
            db.user_watched_zones.some((zone) => zone.name === inserted!.name)
          ) {
            return { data: null, count: null, error: { code: "23505" } };
          }
          db[table].push(inserted!);
          return { data: null, count: null, error: null };
        }
        const rows = db[table].filter((row) => filters.every(([key, value]) => row[key] === value));
        if (action === "delete") {
          if (table === "user_watched_zones" && db.zoneDeleteError) {
            return { data: null, count: null, error: db.zoneDeleteError };
          }
          db[table] = db[table].filter((row) => !rows.includes(row));
        }
        return { data: rows, count: rows.length, error: null };
      };
      const chain = {
        select: () => chain,
        delete: () => ((action = "delete"), chain),
        insert: (row: Row) => ((action = "insert"), (inserted = row), chain),
        eq: (key: string, value: unknown) => (filters.push([key, value]), chain),
        maybeSingle: async () => {
          const { data, error } = run();
          return { data: data?.[0] ?? null, error };
        },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return chain;
    },
  }),
}));

import { createAlert, deleteAlert } from "./alert-queries";

const alert = (id: string, zoneId: string | null, extra: Row = {}) => ({
  id,
  user_id: "user-1",
  watched_zone_id: zoneId,
  is_active: true,
  ...extra,
});

beforeEach(() => {
  db.user_alerts = [];
  db.user_watched_zones = [{ id: "zone-1", user_id: "user-1", name: "Lyon", is_active: true }];
  db.zoneDeleteError = null;
  db.alertInsertError = null;
});

describe("deleteAlert", () => {
  it("supprime avec la dernière alerte d'un lieu la zone qui la servait", async () => {
    db.user_alerts = [alert("alert-1", "zone-1")];
    await deleteAlert("user-1", "alert-1");
    expect(db.user_alerts).toEqual([]);
    expect(db.user_watched_zones).toEqual([]);
  });

  it("garde une zone encore utilisée par une autre alerte, même en pause", async () => {
    db.user_alerts = [alert("alert-1", "zone-1"), alert("alert-2", "zone-1", { is_active: false })];
    await deleteAlert("user-1", "alert-1");
    expect(db.user_alerts).toHaveLength(1);
    expect(db.user_watched_zones).toHaveLength(1);
  });

  it("ne touche à aucune zone pour une alerte sans zone", async () => {
    db.user_alerts = [alert("alert-1", null)];
    await deleteAlert("user-1", "alert-1");
    expect(db.user_alerts).toEqual([]);
    expect(db.user_watched_zones).toHaveLength(1);
  });

  it("réussit quand seule la zone n'a pas pu être supprimée", async () => {
    db.user_alerts = [alert("alert-1", "zone-1")];
    db.zoneDeleteError = { code: "57014" };
    await expect(deleteAlert("user-1", "alert-1")).resolves.toBeUndefined();
    expect(db.user_alerts).toEqual([]);
  });

  it("laisse rétablir l'alerte : sa zone revient avec elle", async () => {
    db.user_alerts = [alert("alert-1", "zone-1")];
    await deleteAlert("user-1", "alert-1");
    await createAlert("user-1", { name: "Lyon", watched_zone_id: "zone-1" });
    expect(db.user_watched_zones).toEqual([
      expect.objectContaining({ id: "zone-1", name: "Lyon" }),
    ]);
    expect(db.user_alerts).toEqual([expect.objectContaining({ watched_zone_id: "zone-1" })]);
  });

  it("ne laisse pas la zone seule quand l'alerte n'a pas pu être rétablie, et permet de réessayer", async () => {
    db.user_alerts = [alert("alert-1", "zone-1")];
    await deleteAlert("user-1", "alert-1");
    db.alertInsertError = { code: "P0001" };
    const restore = () => createAlert("user-1", { name: "Lyon", watched_zone_id: "zone-1" });
    await expect(restore()).rejects.toEqual({ code: "P0001" });
    expect(db.user_watched_zones).toEqual([]);

    db.alertInsertError = null;
    await restore();
    expect(db.user_watched_zones).toHaveLength(1);
    expect(db.user_alerts).toHaveLength(1);
  });

  it("rattache l'alerte rétablie à la zone du même nom créée entre-temps, et n'y touche pas", async () => {
    db.user_alerts = [alert("alert-1", "zone-1")];
    await deleteAlert("user-1", "alert-1");
    db.user_watched_zones = [{ id: "zone-2", user_id: "user-1", name: "Lyon", is_active: true }];
    const restore = () => createAlert("user-1", { name: "Lyon", watched_zone_id: "zone-1" });

    db.alertInsertError = { code: "P0001" };
    await expect(restore()).rejects.toEqual({ code: "P0001" });
    expect(db.user_watched_zones).toEqual([expect.objectContaining({ id: "zone-2" })]);

    db.alertInsertError = null;
    await restore();
    expect(db.user_alerts).toEqual([expect.objectContaining({ watched_zone_id: "zone-2" })]);
  });
});

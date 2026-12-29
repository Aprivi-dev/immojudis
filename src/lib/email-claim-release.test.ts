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

import { releaseEmailClaim } from "@/lib/email-claim-release";

let fake: FakeSupabase;
const seed = (...rows: FakeRow[]) => {
  fake = createFakeSupabase({ sale_reminder_dispatches: rows });
  holder.client = fake.client;
};
const row = (id: string, attempts: number, status = "pending") => ({
  id,
  attempts,
  status,
  error: null,
});

describe("releaseEmailClaim", () => {
  beforeEach(() => seed(row("a", 1), row("b", 1)));

  it("efface un premier essai, et lui seul", async () => {
    await releaseEmailClaim("sale_reminder_dispatches", { id: "a" });
    expect(fake.rows("sale_reminder_dispatches").map(({ id }) => id)).toEqual(["b"]);
  });

  it("rend l'essai consommé quand un essai précédent a échoué", async () => {
    seed(row("a", 3));
    await releaseEmailClaim("sale_reminder_dispatches", { id: "a" });
    expect(fake.rows("sale_reminder_dispatches")).toMatchObject([
      { id: "a", attempts: 2, status: "failed", error: "send_failed" },
    ]);
  });

  it.each(["sent", "failed"])("ne touche pas une ligne « %s »", async (status) => {
    seed(row("a", 1, status));
    await releaseEmailClaim("sale_reminder_dispatches", { id: "a" });
    expect(fake.rows("sale_reminder_dispatches")).toMatchObject([{ status, attempts: 1 }]);
  });
});

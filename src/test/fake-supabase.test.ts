import { describe, expect, it } from "vitest";
import { createFakeSupabase } from "./fake-supabase";

describe("createFakeSupabase", () => {
  const seed = () =>
    createFakeSupabase({
      reports: [
        { id: "absent" },
        { id: "null", share_token_hash: null },
        { id: "set", share_token_hash: "a".repeat(64) },
      ],
    });

  it("reads a column missing from the row as NULL for `is null`", async () => {
    const { data } = await seed().client.from("reports").select("id").is("share_token_hash", null);

    expect(data).toEqual([{ id: "absent" }, { id: "null" }]);
  });

  it("reads a column missing from the row as NULL for `not is null`", async () => {
    const { data } = await seed()
      .client.from("reports")
      .select("id")
      .not("share_token_hash", "is", null);

    expect(data).toEqual([{ id: "set" }]);
  });
});

describe("createFakeSupabase or()", () => {
  const db = () =>
    createFakeSupabase({
      links: [
        { id: "open", expires_at: null },
        { id: "later", expires_at: "2099-01-01T00:00:00.000Z" },
        { id: "past", expires_at: "2020-01-01T00:00:00.000Z" },
        { id: "absent" },
      ],
    });

  it("keeps a row matching any of the comparisons, written as PostgREST reads them", async () => {
    const { data } = await db()
      .client.from("links")
      .select("id")
      .or("expires_at.is.null,expires_at.gt.2026-12-13T10:00:00.000Z");

    expect(data).toEqual([{ id: "open" }, { id: "later" }, { id: "absent" }]);
  });

  it("refuses a nested group instead of ignoring it", () => {
    expect(() =>
      db().client.from("links").select("id").or("and(expires_at.is.null,id.eq.open)"),
    ).toThrow(/n'est pas simulé/);
  });
});

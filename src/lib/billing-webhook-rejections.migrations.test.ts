import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { STRIPE_WEBHOOK_REJECTION_REASONS } from "./billing-webhook-rejections";

/**
 * La liste des motifs n'est écrite côté base que dans la contrainte de
 * `app_private.stripe_webhook_rejections` : le type TypeScript ne doit pas en dériver.
 */
describe("STRIPE_WEBHOOK_REJECTION_REASONS", () => {
  const migrations = resolve("supabase/migrations");
  const MIGRATION = "20261230100000_stripe_webhook_signals.sql";

  it("is the closed list of the table constraint (migration 20261230100000)", () => {
    const sql = readFileSync(resolve(migrations, MIGRATION), "utf8");
    const list = /reason text not null check \(reason in \(([^)]*)\)\)/.exec(sql)?.[1];
    expect(list).toBeDefined();
    const reasons = [...list!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
    expect([...STRIPE_WEBHOOK_REJECTION_REASONS].sort()).toEqual(reasons);
  });

  it("is read against the last definition: no later migration redefines the constraint", () => {
    const later = readdirSync(migrations)
      .filter((file) => file.endsWith(".sql") && file > MIGRATION)
      .filter((file) =>
        readFileSync(resolve(migrations, file), "utf8").includes(
          "stripe_webhook_rejections_reason_check",
        ),
      );
    expect(later).toEqual([]);
  });
});

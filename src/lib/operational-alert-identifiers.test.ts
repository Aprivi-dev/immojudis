import { describe, expect, it } from "vitest";
import { OPERATIONAL_ALERT_IDENTIFIERS_KEY } from "@/lib/operational-alert-identifiers";
import { lastFunctionBody } from "@/test/migrations";

describe("operational alert identifiers key", () => {
  it("is the key the database removes on resolution and after 90 days unseen", () => {
    const key = OPERATIONAL_ALERT_IDENTIFIERS_KEY;
    const sync = lastFunctionBody("app_private.sync_operational_alert");
    const resolutionStart = sync.search(/notification_event\s*=\s*'resolved'/i);
    expect(resolutionStart).toBeGreaterThan(-1);
    const resolution = sync.slice(resolutionStart, sync.indexOf(";", resolutionStart));
    expect(resolution).toMatch(new RegExp(`details\\s*=\\s*details\\s*-\\s*'${key}'`, "i"));
    expect(resolution).toMatch(/notification_members\s*=\s*null/i);

    const purge = lastFunctionBody("app_private.purge_expired_operational_data");
    expect(purge).toMatch(new RegExp(`details\\s*-\\s*'${key}'`, "i"));
    expect(purge).toMatch(new RegExp(`details\\s*\\?\\s*'${key}'`, "i"));
  });
});

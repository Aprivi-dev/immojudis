import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/lib/client-api", () => ({ updateNotificationPreferences: mocks.update }));

import { enableAlertEmailRecap } from "./alert-email-consent";
import * as queryKeys from "@/lib/query-keys";
import { ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/onboarding";

const TEXT_VERSION = ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS.weekly.version;

beforeEach(() => vi.clearAllMocks());

describe("enableAlertEmailRecap", () => {
  it("records the consent with the alert-creation source and the accepted text version, then refreshes the preferences", async () => {
    mocks.update.mockResolvedValue({ preferences: { alertEmailEnabled: true } });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await expect(enableAlertEmailRecap(client, "user-1", TEXT_VERSION)).resolves.toBe(true);

    expect(mocks.update).toHaveBeenCalledWith({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: TEXT_VERSION,
      consentSource: "alert_creation",
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: queryKeys.notificationPreferences("user-1"),
    });
  });

  it("reports a failure instead of throwing, so the saved alert is not rolled back", async () => {
    mocks.update.mockRejectedValue(new Error("offline"));
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await expect(enableAlertEmailRecap(client, "user-1", TEXT_VERSION)).resolves.toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

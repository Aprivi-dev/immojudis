// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/settings";

const state = vi.hoisted(() => ({
  analysis: false as boolean | undefined,
  enabled: false,
  mutate: vi.fn(),
}));
vi.mock("@/hooks/use-has-analysis-access", () => ({
  useHasAnalysisAccess: () => state.analysis,
}));
vi.mock("@/hooks/use-notification-preferences", () => ({
  useNotificationPreferencesQuery: () => ({
    data: { preferences: { alertEmailEnabled: state.enabled } },
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-notification-preference-toggle", () => ({
  useNotificationPreferenceToggle: () => ({ mutate: state.mutate, isPending: false }),
}));

import { AlertEmailRecapToggle } from "./AlertEmailRecapToggle";

beforeEach(() => {
  state.analysis = false;
  state.enabled = false;
  state.mutate.mockReset();
});
afterEach(cleanup);

describe("AlertEmailRecapToggle : version du texte accepté", () => {
  it.each([
    ["compte gratuit", false, SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly],
    ["droits pas encore lus", undefined, SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly],
    ["offre Analyse", true, SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.analysis],
  ])("envoie la version du texte affiché dans la case décochée (%s)", (_label, analysis, text) => {
    state.analysis = analysis;
    render(<AlertEmailRecapToggle userId="user-1" className="" />);
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(checkbox.labels?.[0].textContent).toBe(`${text.label}${text.help}`);
    fireEvent.click(checkbox);
    expect(state.mutate).toHaveBeenCalledWith({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: text.version,
      consentSource: "settings",
    });
  });

  it("n'envoie aucune version avec un retrait", () => {
    state.enabled = true;
    render(<AlertEmailRecapToggle userId="user-1" className="" />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(state.mutate).toHaveBeenCalledWith({
      alertEmailEnabled: false,
      consentSource: "settings",
    });
  });
});

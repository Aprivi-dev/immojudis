import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTOPILOT_HARD_DAY_CAP,
  AUTOPILOT_RECIPIENT_TYPES,
  AUTOPILOT_MIN_DAYS_BEFORE_SALE,
  AUTOPILOT_ART14_MAX_DAYS,
  autopilotBudgetDecision,
  autopilotCaps,
  autopilotPhase,
  autopilotQueueRefusal,
  autopilotRunGate,
  autopilotIdentityComplete,
  autopilotNamedProfessional,
  autopilotEstablishedRecipientType,
  autopilotRecipientType,
  autopilotRecipientTypeRefusal,
  evaluateAutopilotCandidate,
  evaluateAutopilotSafety,
  isAutopilotServiceContact,
  autopilotSilence,
  nextAutopilotRunAt,
  parseAutopilotStats,
  type AutopilotCandidateFacts,
  type AutopilotSettings,
  type AutopilotStats,
} from "@/lib/information-agent/autopilot-rules";
import {
  INFORMATION_AGENT_QUESTION_AUDIENCES,
  informationAgentRoleAudience,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import { frenchPublicHolidays } from "@/lib/french-public-holidays";
import { isWithinAutopilotSendWindow } from "@/lib/information-agent/paris-time";

const NOW = new Date("2026-11-03T09:30:00Z"); // mardi 10 h 30 à Paris

/** Dernier horaire donné par les migrations à la tâche pg_cron du pilote (création ou changement d'horaire). */
function pilotCronSchedule(): string {
  const directory = join(process.cwd(), "supabase/migrations");
  let schedule = "";
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".sql")) continue;
    const sql = readFileSync(join(directory, file), "utf8").replace(/^\s*--.*$/gm, "");
    if (!sql.includes("'immojudis-information-agent-autopilot'")) continue;
    // Le nom, puis un horaire (création) ou deux (ancien, nouveau) : le dernier est celui qui s'applique.
    const found = [
      ...sql.matchAll(
        /'immojudis-information-agent-autopilot'((?:\s*,\s*'[^\s']+(?: [^\s']+){4}')+)/g,
      ),
    ].at(-1);
    if (!found && /cron\.(?:schedule|alter_job)\s*\(/i.test(sql)) {
      throw new Error(`${file} : horaire du pilote illisible, compléter pilotCronSchedule().`);
    }
    if (found) schedule = [...found[1]!.matchAll(/'([^']+)'/g)].at(-1)![1]!;
  }
  return schedule;
}

const stats = (overrides: Partial<AutopilotStats> = {}): AutopilotStats => ({
  ...parseAutopilotStats({}),
  ...overrides,
});

const settings = (overrides: Partial<AutopilotSettings> = {}): AutopilotSettings => ({
  mode: "simulation",
  actingAdminId: "admin-1",
  capTotalOverride: null,
  allowLicitorDecoded: false,
  allowSearchedAddresses: false,
  recipientTypes: ["lawyer"],
  liveAllowed: true,
  art14RuleEnabled: true,
  art14MaxAgeDays: 30,
  aipdAttestedAt: null,
  aipdVersion: null,
  simulationStartedAt: null,
  pausedUntil: null,
  technicalPauseReason: null,
  autoStoppedAt: null,
  autoStopReason: null,
  ...overrides,
});

describe("plage d'envoi (Europe/Paris)", () => {
  it.each([
    ["mardi 10 h 30 (hiver)", "2026-11-03T09:30:00Z", true],
    ["mardi 9 h 29", "2026-11-03T08:29:00Z", false],
    ["mardi 9 h 30 pile", "2026-11-03T08:30:00Z", true],
    ["mardi 11 h 30 pile : borne exclue", "2026-11-03T10:30:00Z", false],
    ["mardi 13 h 59", "2026-11-03T12:59:00Z", false],
    ["mardi 14 h 00", "2026-11-03T13:00:00Z", true],
    ["mardi 16 h 29", "2026-11-03T15:29:00Z", true],
    ["mardi 16 h 30 : borne exclue", "2026-11-03T15:30:00Z", false],
    ["nuit", "2026-11-03T02:00:00Z", false],
    ["samedi 10 h", "2026-11-07T09:00:00Z", false],
    ["dimanche 15 h", "2026-11-08T14:00:00Z", false],
    [
      "jour férié (Toussaint, un dimanche en 2026) : 11 novembre, mercredi",
      "2026-11-11T09:00:00Z",
      false,
    ],
    ["lundi de Pâques 2026 (6 avril)", "2026-04-06T09:00:00Z", false],
    ["Ascension 2026 (14 mai)", "2026-05-14T09:00:00Z", false],
    ["lundi de Pentecôte 2026 (25 mai)", "2026-05-25T09:00:00Z", false],
    ["été : mercredi 8 juillet 10 h Paris = 8 h UTC", "2026-07-08T08:00:00Z", true],
    ["été : 11 h 30 Paris = 9 h 30 UTC, borne exclue", "2026-07-08T09:30:00Z", false],
    ["changement d'heure d'été : lundi 30 mars 10 h (9 h → UTC+2)", "2026-03-30T08:00:00Z", true],
    ["changement d'heure d'hiver : lundi 26 octobre 10 h (UTC+1)", "2026-10-26T09:00:00Z", true],
  ])("%s -> %s", (_label, iso, expected) => {
    expect(isWithinAutopilotSendWindow(new Date(iso))).toBe(expected);
  });

  it("calcule les jours fériés mobiles de plusieurs années", () => {
    expect(frenchPublicHolidays(2026)).toEqual(
      new Set([
        "2026-01-01",
        "2026-05-01",
        "2026-05-08",
        "2026-07-14",
        "2026-08-15",
        "2026-11-01",
        "2026-11-11",
        "2026-12-25",
        "2026-04-06",
        "2026-05-14",
        "2026-05-25",
      ]),
    );
    expect(frenchPublicHolidays(2027).has("2027-03-29")).toBe(true); // lundi de Pâques 2027
    expect(frenchPublicHolidays(2025).has("2025-04-21")).toBe(true);
  });

  it("le garde de passage dit pourquoi il ne passe pas", () => {
    expect(autopilotRunGate(settings({ mode: "off" }), NOW)).toEqual({
      ok: false,
      code: "disabled",
    });
    expect(autopilotRunGate(settings({ autoStoppedAt: "2026-11-01T10:00:00Z" }), NOW)).toEqual({
      ok: false,
      code: "auto_stopped",
    });
    expect(autopilotRunGate(settings({ pausedUntil: "2026-11-04T09:00:00Z" }), NOW)).toEqual({
      ok: false,
      code: "paused",
    });
    expect(autopilotRunGate(settings(), new Date("2026-11-03T02:00:00Z"))).toEqual({
      ok: false,
      code: "outside_window",
    });
    expect(autopilotRunGate(settings(), NOW)).toEqual({ ok: true });
  });

  it("prochain passage : prochaine minute de la tâche (3, 13, 23…) que le garde laisse passer (P12)", () => {
    const next = (at: string, overrides: Partial<AutopilotSettings> = {}) =>
      nextAutopilotRunAt(settings(overrides), new Date(at))?.toISOString() ?? null;
    // Mardi 10 h 31 à Paris : 10 h 33 ; à 10 h 33 pile, ce passage ; juste après, 10 h 43.
    expect(next("2026-11-03T09:31:00Z")).toBe("2026-11-03T09:33:00.000Z");
    expect(next("2026-11-03T09:33:00Z")).toBe("2026-11-03T09:33:00.000Z");
    expect(next("2026-11-03T09:33:01Z")).toBe("2026-11-03T09:43:00.000Z");
    // Lundi 16/11, 8 h à Paris : rien avant le passage de 9 h 33.
    expect(next("2026-11-16T07:00:00Z")).toBe("2026-11-16T08:33:00.000Z");
    // Pause de midi, dès le passage de 11 h 23 : 14 h 03.
    expect(next("2026-11-03T10:24:00Z")).toBe("2026-11-03T13:03:00.000Z");
    // Vendredi soir : lundi 9 h 33 ; veille du 11 novembre (férié) : jeudi 9 h 33.
    expect(next("2026-11-06T16:00:00Z")).toBe("2026-11-09T08:33:00.000Z");
    expect(next("2026-11-10T16:00:00Z")).toBe("2026-11-12T08:33:00.000Z");
    // Week-end du passage à l'heure d'hiver : lundi 9 h 33 à Paris, une heure plus tard en UTC.
    expect(next("2026-10-23T16:00:00Z")).toBe("2026-10-26T08:33:00.000Z");
    // Pause : premier passage après sa fin.
    expect(next("2026-11-03T09:31:00Z", { pausedUntil: "2026-11-04T09:05:00Z" })).toBe(
      "2026-11-04T09:13:00.000Z",
    );
    // Éteint ou arrêté automatiquement : aucun passage sans action d'un administrateur.
    expect(next("2026-11-03T09:31:00Z", { mode: "off" })).toBeNull();
    expect(next("2026-11-03T09:31:00Z", { autoStoppedAt: "2026-11-03T09:00:00Z" })).toBeNull();
  });

  it("prochain passage : les minutes annoncées sont celles de la tâche pg_cron des migrations", () => {
    const schedule = pilotCronSchedule();
    const [, first, last, step] = /^(\d+)-(\d+)\/(\d+) \* \* \* \*$/.exec(schedule) ?? [];
    expect(step, `horaire « ${schedule} » attendu sous la forme « a-b/n * * * * »`).toBeDefined();
    const planned: number[] = [];
    for (let minute = Number(first); minute <= Number(last); minute += Number(step)) {
      planned.push(minute);
    }
    // Mardi, de 10 h à 11 h à Paris : la plage d'envoi est ouverte toute l'heure.
    const announced = new Set(
      Array.from({ length: 60 }, (_, minute) => {
        const now = new Date(Date.UTC(2026, 10, 3, 9, minute));
        return nextAutopilotRunAt(settings(), now)!.getUTCMinutes();
      }),
    );
    expect([...announced].sort((a, b) => a - b)).toEqual(planned);
  });

  it("passage à la demande : simulation seulement, sans plage horaire ; pause et arrêt tiennent", () => {
    const saturday = new Date("2026-11-14T13:00:00Z"); // samedi 14 h à Paris
    const onDemand = { onDemand: true };
    // La tâche planifiée garde sa plage horaire.
    expect(autopilotRunGate(settings(), saturday)).toEqual({ ok: false, code: "outside_window" });
    expect(autopilotRunGate(settings(), saturday, onDemand)).toEqual({ ok: true });
    for (const mode of ["off", "live"] as const) {
      for (const when of [saturday, NOW]) {
        expect(autopilotRunGate(settings({ mode }), when, onDemand)).toEqual({
          ok: false,
          code: "not_simulation",
        });
      }
    }
    expect(
      autopilotRunGate(settings({ pausedUntil: "2026-11-15T09:00:00Z" }), saturday, onDemand),
    ).toEqual({ ok: false, code: "paused" });
    expect(
      autopilotRunGate(settings({ autoStoppedAt: "2026-11-14T10:00:00Z" }), saturday, onDemand),
    ).toEqual({ ok: false, code: "auto_stopped" });
  });
});

describe("pilote muet (alerte information_agent.autopilot.silent)", () => {
  // `lastScheduledRunAt` : dernier passage PLANIFIÉ, tel que `loadLastAutopilotRunAt` le lit.
  const state = (now: string, lastScheduledRunAt: string | null, over = {}) =>
    autopilotSilence(settings(over), lastScheduledRunAt, new Date(now));
  const LONG_AGO = "2026-10-30T15:20:00Z"; // vendredi 30/10, 16 h 20 à Paris

  it("plage ouverte et passage planifié récent : actif, l'alerte se referme", () => {
    // Mardi 10 h 30 à Paris, passage de 10 h 20.
    expect(state("2026-11-03T09:30:00Z", "2026-11-03T09:20:30Z")).toBe("active");
    // 39 minutes de plage depuis le dernier passage.
    expect(state("2026-11-03T09:30:00Z", "2026-11-03T08:51:00Z")).toBe("active");
  });

  it("plage ouverte et 40 minutes de plage sans passage planifié : muet", () => {
    expect(state("2026-11-03T09:30:00Z", "2026-11-03T08:50:00Z")).toBe("silent");
    expect(state("2026-11-03T09:30:00Z", null)).toBe("silent");
    // Mode réel : même règle.
    expect(state("2026-11-03T09:30:00Z", null, { mode: "live" })).toBe("silent");
  });

  it("seul un passage lancé à la main : muet (il n'entre pas dans le dernier passage planifié)", () => {
    // Un passage à la main a eu lieu à 10 h 25 ; le dernier passage planifié date de la veille.
    expect(state("2026-11-03T09:30:00Z", "2026-11-02T15:20:00Z")).toBe("silent");
  });

  it("plage fermée : inconnu, rien n'est écrit, même sans passage depuis longtemps", () => {
    for (const now of [
      "2026-11-03T11:00:00Z", // mardi 12 h, pause de midi
      "2026-11-03T10:30:00Z", // mardi 11 h 30 : la borne de fin est exclue
      "2026-11-03T20:00:00Z", // nuit
      "2026-11-07T10:00:00Z", // samedi
      "2026-11-11T09:30:00Z", // 11 novembre, férié
    ]) {
      expect(state(now, LONG_AGO), now).toBe("unknown");
    }
  });

  it("pilote éteint, arrêté automatiquement ou en pause : actif, l'alerte se referme", () => {
    expect(state("2026-11-03T09:30:00Z", null, { mode: "off" })).toBe("active");
    expect(state("2026-11-03T09:30:00Z", null, { autoStoppedAt: "2026-11-03T08:00:00Z" })).toBe(
      "active",
    );
    expect(state("2026-11-03T09:30:00Z", null, { pausedUntil: "2026-11-04T09:00:00Z" })).toBe(
      "active",
    );
    // La nuit aussi : l'horaire ne compte pas quand le pilote est éteint.
    expect(state("2026-11-03T20:00:00Z", null, { mode: "off" })).toBe("active");
  });

  it("cumule la plage ouverte depuis le dernier passage : fin d'après-midi, puis lundi matin", () => {
    // Dernier passage le vendredi 13/11 à 16 h 25 : 5 minutes de plage jusqu'à 16 h 30.
    const friday = "2026-11-13T15:25:00Z";
    expect(state("2026-11-16T09:00:00Z", friday)).toBe("active"); // 5 + 30 minutes
    expect(state("2026-11-16T09:05:00Z", friday)).toBe("silent"); // 5 + 35 minutes
  });

  it("cumule de part et d'autre de la pause de midi, sans s'y refermer", () => {
    // Dernier passage à 11 h : 29 minutes à 11 h 29, puis la plage ferme jusqu'à 14 h.
    const late = "2026-11-03T10:00:00Z";
    expect(state("2026-11-03T10:29:00Z", late)).toBe("active");
    expect(state("2026-11-03T11:00:00Z", late)).toBe("unknown");
    expect(state("2026-11-03T13:05:00Z", late)).toBe("active"); // 30 + 5 minutes
    expect(state("2026-11-03T13:10:00Z", late)).toBe("silent"); // 30 + 10 minutes
  });

  it("une journée entière de tâche planifiée morte : jamais « actif », puis actif au premier passage", () => {
    const friday = "2026-11-13T15:25:00Z";
    const states: string[] = [];
    // Santé opérationnelle toutes les 30 minutes, lundi 16/11 de 0 h à 23 h 30 (UTC).
    for (let at = Date.parse("2026-11-16T00:00:00Z"); at < Date.parse("2026-11-17T00:00:00Z"); ) {
      states.push(state(new Date(at).toISOString(), friday));
      at += 30 * 60_000;
    }
    expect(states).toContain("silent");
    expect(states.slice(states.indexOf("silent"))).not.toContain("active");
    // Premier passage planifié revenu (fin à 10 h 40 et 30 s) : l'alerte se referme.
    expect(state("2026-11-17T09:45:00Z", "2026-11-17T09:40:30Z")).toBe("active");
  });

  it("le compte repart de la fin d'une pause et de la mise en route de la simulation", () => {
    // Pause finie à 10 h 05 : les créneaux de 10 h 10, 10 h 20 et 10 h 30, puis 10 h 40.
    const pause = { pausedUntil: "2026-11-03T09:05:00Z" };
    expect(state("2026-11-03T09:40:00Z", null, pause)).toBe("active");
    expect(state("2026-11-03T09:50:00Z", null, pause)).toBe("silent");
    const started = { simulationStartedAt: "2026-11-03T09:00:00Z" };
    expect(state("2026-11-03T09:30:00Z", null, started)).toBe("active");
    expect(state("2026-11-03T09:40:00Z", null, started)).toBe("silent");
  });

  it("plage à l'heure de Paris : changements d'heure d'octobre et de mars", () => {
    // 8 h 20 UTC : 9 h 20 le lundi 26/10 (heure d'hiver) et le vendredi 27/03 (heure d'hiver), plage fermée.
    expect(state("2026-10-26T08:20:00Z", null)).toBe("unknown");
    expect(state("2026-03-27T08:20:00Z", null)).toBe("unknown");
    // 7 h 20 UTC : 9 h 20 le lundi 30/03 (heure d'été), plage fermée.
    expect(state("2026-03-30T07:20:00Z", null)).toBe("unknown");
    // Dernier passage le vendredi 23/10 à 16 h 20 (heure d'été) : 10 minutes, puis la plage du lundi 26/10
    // s'ouvre à 9 h 30 heure d'hiver (8 h 30 UTC).
    const friday = "2026-10-23T14:20:00Z";
    expect(state("2026-10-26T08:55:00Z", friday)).toBe("active"); // 10 + 25 minutes
    expect(state("2026-10-26T09:00:00Z", friday)).toBe("silent"); // 10 + 30 minutes
  });
});

describe("phases et plafonds", () => {
  const first = "2026-10-01T10:00:00Z";
  const clean = (week: number) => ({ week, sent: 10, complaints: 0, permanent_bounces: 0 });

  it.each([
    [0, 1, 5, 3],
    [8, 2, 10, 12],
    [15, 3, 20, 12],
    [22, 4, 30, 12],
    [29, 5, 40, 12],
    [200, 5, 40, 12],
  ])(
    "jour %i après le premier envoi propre : phase %i, %i par jour, %i par heure",
    (days, index, day, hour) => {
      const now = new Date(Date.parse(first) + days * 86_400_000);
      const phase = autopilotPhase(first, [0, 1, 2, 3].map(clean), now);
      expect([phase.index, phase.dayCap, phase.hourCap]).toEqual([index, day, hour]);
    },
  );

  it("sans envoi réel, on reste en semaine 1", () => {
    expect(autopilotPhase(null, [], NOW).index).toBe(1);
  });

  const week = (index: number, sent: number, permanent_bounces = 0, complaints = 0) => ({
    week: index,
    sent,
    complaints,
    permanent_bounces,
  });
  /** Phase au milieu de la semaine qui suit la dernière semaine donnée. */
  const phaseAfter = (weeks: ReturnType<typeof week>[]) =>
    autopilotPhase(
      first,
      weeks,
      new Date(Date.parse(first) + (weeks.at(-1)!.week + 1.5) * 7 * 86_400_000),
    ).index;

  it("un rebond isolé n'arrête pas la montée, même sur peu d'envois", () => {
    expect(phaseAfter([week(0, 10, 1)])).toBe(2);
    expect(phaseAfter([week(0, 10, 1), week(1, 40, 1), week(2, 40)])).toBe(4);
  });

  it("sur peu d'envois, les rebonds se comptent avec ceux des semaines précédentes", () => {
    expect(phaseAfter([week(0, 10, 1), week(1, 10, 1)])).toBe(2);
    // Quatre semaines au plus : le premier rebond ne compte plus dans la cinquième.
    expect(phaseAfter([week(0, 5, 1), week(1, 5), week(2, 5), week(3, 5), week(4, 5, 1)])).toBe(5);
  });

  it("une semaine à trop de rebonds fait attendre, puis la montée reprend", () => {
    expect(phaseAfter([week(0, 40, 2)])).toBe(1);
    expect(phaseAfter([week(0, 40, 2), week(1, 40)])).toBe(2);
    expect(phaseAfter([week(0, 100, 2)])).toBe(2);
  });

  it("une plainte ramène à la première phase, puis quatre semaines sans plainte la font reprendre", () => {
    const steady = [0, 1, 2, 3, 4, 5].map((index) => week(index, 40));
    const complaint = week(6, 40, 0, 1);
    // Dès la semaine en cours.
    const during = new Date(Date.parse(first) + 6.5 * 7 * 86_400_000);
    expect(autopilotPhase(first, steady, during).index).toBe(5);
    expect(autopilotPhase(first, [...steady, complaint], during).index).toBe(1);
    const quiet = [7, 8, 9, 10, 11].map((index) => week(index, 25));
    const after = (count: number) => phaseAfter([...steady, complaint, ...quiet.slice(0, count)]);
    expect([0, 1, 2, 3, 4, 5].map(after)).toEqual([1, 1, 1, 1, 2, 3]);
  });

  it("une semaine sans envoi ne fait pas monter et ne compte pas parmi les quatre sans plainte", () => {
    const at = (weeks: ReturnType<typeof week>[], current: number) =>
      autopilotPhase(first, weeks, new Date(Date.parse(first) + (current + 0.5) * 7 * 86_400_000))
        .index;
    // 25 envois, 40 avec une plainte, puis neuf semaines d'arrêt : la reprise se fait à la première phase.
    const complained = [week(0, 25), week(1, 40, 0, 1)];
    expect(at(complained, 11)).toBe(1);
    // Il faut ensuite quatre semaines d'envois, qu'une nouvelle pause ne remplace pas.
    const resumed = [11, 12, 14].map((index) => week(index, 25));
    expect(at([...complained, ...resumed], 15)).toBe(1);
    expect(at([...complained, ...resumed, week(15, 25)], 16)).toBe(2);
    // Sans plainte, une pause garde la phase atteinte.
    expect(at([week(0, 25)], 9)).toBe(2);
  });

  it("le plafond effectif est le minimum entre la phase, le réglage, l'environnement et le plafond dur", () => {
    const base = { firstAutopilotSendAt: first, weeks: [0, 1, 2, 3].map(clean) };
    const late = new Date(Date.parse(first) + 60 * 86_400_000);
    expect(autopilotCaps(base, { capTotalOverride: null }, {}, late).dayCap).toBe(
      AUTOPILOT_HARD_DAY_CAP,
    );
    expect(autopilotCaps(base, { capTotalOverride: 12 }, {}, late).dayCap).toBe(12);
    expect(
      autopilotCaps(
        base,
        { capTotalOverride: 15 },
        { INFORMATION_AGENT_AUTOPILOT_DAILY_CAP: "7" },
        late,
      ).dayCap,
    ).toBe(7);
    expect(
      autopilotCaps(
        base,
        { capTotalOverride: null },
        { INFORMATION_AGENT_AUTOPILOT_DAILY_CAP: "500" },
        late,
      ).dayCap,
    ).toBe(AUTOPILOT_HARD_DAY_CAP);
    expect(
      autopilotCaps(
        base,
        { capTotalOverride: null },
        { INFORMATION_AGENT_AUTOPILOT_DAILY_CAP: "x" },
        late,
      ).dayCap,
    ).toBe(AUTOPILOT_HARD_DAY_CAP);
  });
});

describe("budget d'un envoi", () => {
  const caps = { dayCap: 5, hourCap: 3, phase: autopilotPhase(null, [], NOW) };
  const decide = (
    s: Partial<AutopilotStats>,
    extra: {
      recipientType?: InformationAgentQuestionAudience;
      domain?: string | null;
      court?: string | null;
      random?: number;
    } = {},
  ) =>
    autopilotBudgetDecision({
      stats: stats(s),
      caps,
      recipientType: extra.recipientType ?? "lawyer",
      domain: extra.domain ?? "cabinet-a.fr",
      court: extra.court ?? "T1",
      now: NOW,
      random: extra.random ?? 0.5,
    });

  it("accepte quand rien n'est atteint", () => {
    expect(decide({})).toEqual({ ok: true });
  });
  it("plafond du jour, manuels inclus (le total compte tous les envois)", () => {
    expect(decide({ sentTodayTotal: 5 })).toEqual({ ok: false, scope: "run", code: "cap_reached" });
    expect(decide({ sentTodayTotal: 4 })).toEqual({ ok: true });
  });
  it("plafond de l'heure", () => {
    expect(decide({ sentLastHourTotal: 3 })).toEqual({ ok: false, scope: "run", code: "hour_cap" });
  });
  it("intervalle aléatoire de 2 à 12 minutes depuis le dernier envoi", () => {
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
    expect(decide({ lastSendAt: at(1) }, { random: 0 }).ok).toBe(false);
    expect(decide({ lastSendAt: at(3) }, { random: 0 }).ok).toBe(true);
    expect(decide({ lastSendAt: at(3) }, { random: 0.5 })).toMatchObject({
      ok: false,
      code: "interval",
    });
    expect(decide({ lastSendAt: at(13) }, { random: 0.999 }).ok).toBe(true);
  });
  it("un cabinet : 1 par jour et 2 par 7 jours, 15 minutes entre deux envois", () => {
    expect(decide({ todayByDomain: { "cabinet-a.fr": 1 } })).toEqual({
      ok: false,
      scope: "candidate",
      code: "domain_cap",
    });
    expect(decide({ weekByDomain: { "cabinet-a.fr": 2 } })).toMatchObject({ code: "domain_cap" });
    expect(decide({ weekByDomain: { "cabinet-a.fr": 1 } })).toEqual({ ok: true });
    expect(decide({ recentDomains: ["cabinet-a.fr"] })).toMatchObject({ code: "domain_spacing" });
    expect(decide({ todayByDomain: { "cabinet-b.fr": 1 } })).toEqual({ ok: true });
  });
  it("un type autre que l'avocat : 3 par jour, pris dans le plafond global ; les avocats continuent", () => {
    const counted = { sharedStructureCountsComplete: true };
    const notary = { recipientType: "notary" } as const;
    expect(decide({ ...counted, todayByRecipientType: { notary: 2 } }, notary)).toEqual({
      ok: true,
    });
    const capped = { ...counted, todayByRecipientType: { notary: 3, lawyer: 9 } };
    expect(decide(capped, notary)).toEqual({
      ok: false,
      scope: "candidate",
      code: "recipient_type_cap",
    });
    expect(decide(capped, { recipientType: "other" })).toEqual({ ok: true });
    expect(decide(capped)).toEqual({ ok: true });
    // Le plafond global reste le premier, et ceux de la structure s'appliquent aussi.
    expect(decide({ ...counted, sentTodayTotal: 5 }, notary)).toMatchObject({
      code: "cap_reached",
    });
    expect(decide({ ...counted, todayByDomain: { "cabinet-a.fr": 1 } }, notary)).toMatchObject({
      code: "domain_cap",
    });
  });
  it("compte par type incomplet : rien ne part vers ce type, les avocats continuent", () => {
    const incomplete = { sharedStructureCountsComplete: false };
    expect(decide(incomplete, { recipientType: "state_service" })).toEqual({
      ok: false,
      scope: "candidate",
      code: "recipient_type_count_incomplete",
    });
    expect(decide(incomplete)).toEqual({ ok: true });
  });
  it("un tribunal : 3 par jour, on passe au candidat suivant", () => {
    expect(decide({ todayByCourt: { T1: 3 } })).toEqual({
      ok: false,
      scope: "candidate",
      code: "court_cap",
    });
    expect(decide({ todayByCourt: { T2: 3 } })).toEqual({ ok: true });
  });
});

describe("type du destinataire", () => {
  it("vient de la nature et de l'audience enregistrées avec la mission", () => {
    const typeOf = (recipientKind: string, questionAudience?: unknown) =>
      autopilotRecipientType({ recipientKind, questionAudience });
    expect(typeOf("source_lawyer")).toBe("lawyer");
    for (const type of INFORMATION_AGENT_QUESTION_AUDIENCES) {
      expect(typeOf("source_contact", type)).toBe(type === "lawyer" ? null : type);
    }
    expect(typeOf("source_contact", "seller")).toBeNull();
    expect(typeOf("source_contact")).toBeNull();
    expect(typeOf("manual_professional", "notary")).toBeNull();
  });

  it("le type vient du rôle du contact : celui que seule la vente désigne ne suffit pas", () => {
    const type = (
      questionAudience: string,
      role: string | null,
      structureKind: string | null = null,
    ) =>
      autopilotEstablishedRecipientType({
        recipientKind: role === "lawyer" ? "source_lawyer" : "source_contact",
        questionAudience,
        roleAudience: informationAgentRoleAudience({ role, structureKind }),
      });
    expect(type("lawyer", "lawyer")).toBe("lawyer");
    expect(type("notary", "notary")).toBe("notary");
    expect(type("judicial_officer", "commissaire_de_justice")).toBe("judicial_officer");
    expect(type("state_service", "organizer", "state_service")).toBe("state_service");
    expect(type("sale_organizer", "organizer", "sale_organizer")).toBe("sale_organizer");
    expect(type("other", "source_contact")).toBe("other");
    // « Contact de l'annonce » d'une vente notariale, d'une cession ou d'une vente d'un organisateur.
    for (const audience of ["notary", "state_service", "sale_organizer"]) {
      expect(type(audience, "source_contact")).toBeNull();
      expect(type(audience, "organizer")).toBeNull();
      expect(type(audience, null)).toBeNull();
    }
  });

  it("réglage par défaut : l'avocat seul ; chaque autre type est fermé, puis ouvert par le réglage", () => {
    const closed = settings();
    expect(autopilotRecipientTypeRefusal("other", closed)).toBe("recipient_type_closed_other");
    for (const type of AUTOPILOT_RECIPIENT_TYPES) {
      expect(autopilotRecipientTypeRefusal(type, closed)).toBe(
        type === "lawyer" ? null : `recipient_type_closed_${type}`,
      );
      expect(
        autopilotRecipientTypeRefusal(type, settings({ recipientTypes: ["lawyer", type] })),
      ).toBeNull();
    }
    expect(autopilotRecipientTypeRefusal(null, settings({ recipientTypes: ["lawyer"] }))).toBe(
      "recipient_type_unknown",
    );
  });

  it("greffe : reconnu à l'origine de son adresse, jamais à son audience", () => {
    const recipient = { recipientKind: "source_contact", questionAudience: "other" };
    const recipientOrigin = "court_registry_fallback";
    expect(autopilotRecipientType(recipient)).toBe("other");
    expect(autopilotRecipientType({ ...recipient, recipientOrigin })).toBe("court_registry");
    expect(autopilotEstablishedRecipientType({ ...recipient, recipientOrigin })).toBe(
      "court_registry",
    );
  });

  it.each([
    ["avocat nommé", {}, true],
    ["notaire nommé", { recipientType: "notary" }, true],
    ["commissaire de justice nommé", { recipientType: "judicial_officer" }, true],
    ["organisateur", { recipientType: "sale_organizer" }, false],
    ["service de l'État", { recipientType: "state_service" }, false],
    ["rôle non établi", { recipientType: "other" }, false],
    ["nom hors de la rubrique de contact", { namedInContactField: false }, false],
    ["sans personne reconnue", { identityKeys: [] }, false],
    [
      "SIREN ou structure seuls",
      { identityKeys: ["siren|123456789", "structure|office|1"] },
      false,
    ],
  ] as const)("messagerie grand public, professionnel nommé : %s", (_label, facts, expected) => {
    expect(
      autopilotNamedProfessional({
        recipientType: "lawyer",
        identityKeys: ["lawyer|bordeaux|dupont jean"],
        namedInContactField: true,
        ...facts,
      }),
    ).toBe(expected);
  });

  const closedField = [{ kind: "source_block", field: "source_property_features.contact.email" }];
  it("boîte ou structure d'un champ fermé de la source, jamais d'un texte libre", () => {
    const email = "contact@example.test";
    const box = { email, addressKind: "generic" };
    expect(isAutopilotServiceContact({ ...box, provenance: closedField })).toBe(true);
    expect(
      isAutopilotServiceContact({
        ...box,
        provenance: [{ kind: "sale_field", field: "lawyer_contact" }],
      }),
    ).toBe(true);
    expect(
      isAutopilotServiceContact({ email, structureKind: "office", provenance: closedField }),
    ).toBe(true);
    expect(isAutopilotServiceContact({ email, officeCode: "33001", provenance: closedField })).toBe(
      true,
    );
    for (const field of [
      "source_blocks.operator_contacts[0]",
      "source_blocks_by_source.agrasc:primary.operator_contacts[1]",
    ]) {
      const provenance = [{ kind: "source_block", field }];
      const organizer = { structureKind: "sale_organizer", provenance };
      expect(isAutopilotServiceContact({ ...organizer, email: "ventes@agorastore.fr" })).toBe(true);
      // La liste reprend la description libre : hors d'un opérateur connu, ce n'est pas un champ fermé.
      expect(isAutopilotServiceContact({ ...organizer, email })).toBe(false);
    }
    // Adresse nominative sans structure connue, ou adresse lue ailleurs que dans un champ fermé.
    expect(
      isAutopilotServiceContact({ email, addressKind: "nominative", provenance: closedField }),
    ).toBe(false);
    for (const provenance of [
      [{ kind: "source_block", field: "source_blocks.description" }],
      [{ kind: "source_block", field: "source_blocks.operator_description" }],
      [{ kind: "source_block", field: "information_agent_contacts" }],
      [{ kind: "source_text", field: "description" }],
      [],
    ]) {
      expect(isAutopilotServiceContact({ ...box, officeCode: "33001", provenance })).toBe(false);
    }
  });

  it("identité : personne nommée pour l'avocat ; une structure suffit aux autres types", () => {
    const person = ["lawyer|bordeaux|dupont jean"];
    const structure = ["structure|domain|cabinet-dupont.fr"];
    const complete = (
      recipientType: InformationAgentQuestionAudience,
      identityKeys: string[],
      serviceContact: boolean,
      firmDomain: string | null = null,
    ) => autopilotIdentityComplete({ recipientType, identityKeys, serviceContact, firmDomain });
    expect(complete("lawyer", person, false)).toBe(true);
    expect(complete("lawyer", structure, true)).toBe(false);
    expect(complete("state_service", structure, true)).toBe(true);
    expect(complete("state_service", [], true)).toBe(true);
    expect(complete("state_service", structure, false)).toBe(false);
    // Domaine au nom du cabinet : pour un avocat seulement.
    expect(complete("lawyer", structure, false, "cabinet-dupont.fr")).toBe(true);
    expect(complete("notary", structure, false, "cabinet-dupont.fr")).toBe(false);
    expect(complete("other", structure, false, "cabinet-dupont.fr")).toBe(false);
  });
});

describe("candidat du pilote", () => {
  const ok: AutopilotCandidateFacts = {
    sourceKind: "sale_listing",
    recipientType: "lawyer",
    selectedUnambiguously: true,
    identityComplete: true,
    addressHygieneIssue: null,
    consumerDomain: false,
    namedProfessional: false,
    licitorDecoded: false,
    addressObservedAt: "2026-10-20T10:00:00Z",
    mailDomain: "ok",
    saleDate: "2026-12-01T10:00:00Z",
    hasUnpublishedGap: true,
    humanDraftExists: false,
    identityExcluded: false,
    contactFirstRecordedAt: "2026-10-20T10:00:00Z",
    alreadyInformed: false,
    lastReplyAt: null,
    lastLongPauseReplyAt: null,
    silentSendsInSixMonths: 0,
    lastSilenceAfterSilenceAt: null,
    lastSendAt: null,
  };
  const verdict = (facts: Partial<AutopilotCandidateFacts>, s: Partial<AutopilotSettings> = {}) =>
    evaluateAutopilotCandidate({ ...ok, ...facts }, settings(s), NOW);

  it("accepte l'avocat poursuivant de l'annonce", () => {
    expect(verdict({})).toEqual({ ok: true });
  });

  it("adresse retrouvée par l'agent : réglage ouvert, avocat seul, et jamais une autre origine", () => {
    const open = { allowSearchedAddresses: true, recipientTypes: ["lawyer", "notary"] as const };
    for (const sourceKind of ["other_listing", "firm_website"]) {
      expect(verdict({ sourceKind })).toEqual({ ok: false, code: "searched_address_refused" });
      expect(verdict({ sourceKind }, open)).toEqual({ ok: true });
      expect(verdict({ sourceKind, recipientType: "notary" }, open)).toEqual({
        ok: false,
        code: "source_not_sale_listing",
      });
      expect(verdict({ sourceKind, consumerDomain: true }, open)).toEqual({
        ok: false,
        code: "consumer_domain",
      });
      const queued = { ...ok, sourceKind };
      expect(autopilotQueueRefusal(queued, settings(), NOW)).toBe("searched_address_refused");
      expect(autopilotQueueRefusal(queued, settings(open), NOW)).toBeNull();
    }
    for (const sourceKind of ["admin_entry", "official_directory"]) {
      expect(verdict({ sourceKind }, open)).toEqual({ ok: false, code: "source_not_sale_listing" });
    }
  });

  it.each([
    ["greffe de secours", { sourceKind: "court_registry_fallback" }, "court_registry_refused"],
    ["adresse retrouvée par recherche", { sourceKind: "agent_search" }, "source_not_sale_listing"],
    [
      "origine de l'adresse absente (aucune valeur par défaut)",
      { sourceKind: null },
      "source_not_sale_listing",
    ],
    ["saisie d'administrateur", { sourceKind: "admin_entry" }, "source_not_sale_listing"],
    ["annuaire officiel", { sourceKind: "official_directory" }, "source_not_sale_listing"],
    ["notaire, type fermé", { recipientType: "notary" }, "recipient_type_closed_notary"],
    [
      "service de l'État, type fermé",
      { recipientType: "state_service" },
      "recipient_type_closed_state_service",
    ],
    ["rôle non établi, type fermé", { recipientType: "other" }, "recipient_type_closed_other"],
    ["type inconnu", { recipientType: null }, "recipient_type_unknown"],
    [
      "plusieurs adresses ou confiance faible",
      { selectedUnambiguously: false },
      "contact_ambiguous",
    ],
    [
      "identité incomplète (sans barreau ni ville)",
      { identityComplete: false },
      "identity_incomplete",
    ],
    ["adresse mal formée", { addressHygieneIssue: "artifact" }, "address_invalid"],
    ["messagerie grand public", { consumerDomain: true }, "consumer_domain"],
    ["adresse Licitor décodée sans réglage", { licitorDecoded: true }, "licitor_decoded_refused"],
    [
      "adresse relevée il y a plus de 6 mois",
      { addressObservedAt: "2026-04-01T10:00:00Z" },
      "address_stale",
    ],
    ["adresse sans date de relevé", { addressObservedAt: null }, "address_stale"],
    ["domaine sans messagerie", { mailDomain: "no_mail" }, "mx_invalid"],
    ["audience dans moins de 10 jours", { saleDate: "2026-11-10T10:00:00Z" }, "sale_too_soon"],
    ["audience inconnue", { saleDate: null }, "sale_undated"],
    [
      "aucune lacune sur des pièces ou faits non publiés",
      { hasUnpublishedGap: false },
      "no_unpublished_gap",
    ],
    ["brouillon d'un administrateur existant", { humanDraftExists: true }, "admin_draft_exists"],
    ["identité exclue (mauvais destinataire)", { identityExcluded: true }, "identity_excluded"],
    [
      "90 jours de pause après une réponse à une demande qui n'annonçait pas le délai court",
      { lastReplyAt: "2026-09-10T10:00:00Z", lastLongPauseReplyAt: "2026-09-10T10:00:00Z" },
      "reply_pause",
    ],
    [
      "6 mois sans envoi après 2 silences",
      { silentSendsInSixMonths: 2, lastSendAt: "2026-08-01T10:00:00Z" },
      "silence_pause",
    ],
  ])("refuse : %s", (_label, facts, code) => {
    expect(verdict(facts as Partial<AutopilotCandidateFacts>)).toEqual({ ok: false, code });
  });

  it("deux refus cumulés : le premier de cet ordre est le motif journalisé", () => {
    const ordered: Array<[string, Partial<AutopilotCandidateFacts>]> = [
      ["source_not_sale_listing", { sourceKind: "admin_entry" }],
      ["identity_incomplete", { identityComplete: false }],
      ["address_invalid", { addressHygieneIssue: "artifact" }],
      ["consumer_domain", { consumerDomain: true }],
      ["licitor_decoded_refused", { licitorDecoded: true }],
      ["address_stale", { addressObservedAt: null }],
      ["identity_excluded", { identityExcluded: true }],
      ["recipient_type_closed_notary", { recipientType: "notary" }],
      ["contact_ambiguous", { selectedUnambiguously: false }],
      ["mx_invalid", { mailDomain: "no_mail" }],
      ["sale_undated", { saleDate: null }],
      ["no_unpublished_gap", { hasUnpublishedGap: false }],
      ["admin_draft_exists", { humanDraftExists: true }],
      ["art14_unknown", { contactFirstRecordedAt: null }],
      ["reply_pause", { lastReplyAt: "2026-10-30T10:00:00Z" }],
      ["silence_pause", { silentSendsInSixMonths: 2, lastSendAt: "2026-10-01T10:00:00Z" }],
    ];
    ordered.forEach(([code, first], index) => {
      for (const [, second] of ordered.slice(index + 1)) {
        expect(verdict({ ...first, ...second })).toEqual({ ok: false, code });
      }
    });
  });

  it("accepte l'adresse Licitor décodée seulement quand le réglage est activé", () => {
    expect(verdict({ licitorDecoded: true }, { allowLicitorDecoded: true })).toEqual({ ok: true });
  });

  it.each(["notary", "judicial_officer"] as const)(
    "adresse Licitor décodée, type ouvert (%s) : le réglage seul décide, à la file comme à la vérification complète",
    (recipientType) => {
      const decoded = { ...ok, recipientType, licitorDecoded: true };
      for (const allowLicitorDecoded of [true, false]) {
        const opened = { allowLicitorDecoded, recipientTypes: ["lawyer", recipientType] as const };
        const code = allowLicitorDecoded ? null : "licitor_decoded_refused";
        expect(verdict(decoded, opened)).toEqual(code ? { ok: false, code } : { ok: true });
        expect(autopilotQueueRefusal(decoded, settings(opened), NOW)).toBe(code);
      }
    },
  );

  it("messagerie grand public : admise pour un professionnel nommé, à la file comme à la vérification complète", () => {
    const named = { ...ok, consumerDomain: true, namedProfessional: true };
    expect(verdict(named)).toEqual({ ok: true });
    expect(autopilotQueueRefusal(named, settings(), NOW)).toBeNull();
    expect(autopilotQueueRefusal({ ...named, namedProfessional: false }, settings(), NOW)).toBe(
      "consumer_domain",
    );
  });

  describe("greffe du référentiel", () => {
    const court = {
      sourceKind: "court_registry_fallback",
      recipientType: "court_registry",
      contactFirstRecordedAt: null,
    } as const;
    const open = { recipientTypes: ["lawyer", "court_registry"] } as const;

    it("type fermé par défaut ; ouvert, l'article 14 ne vise pas son adresse de service", () => {
      expect(verdict(court)).toEqual({ ok: false, code: "recipient_type_closed_court_registry" });
      expect(verdict(court, open)).toEqual({ ok: true });
    });

    it.each([
      [
        "adresse qui n'est pas du référentiel",
        { sourceKind: "sale_listing" },
        "court_registry_refused",
      ],
      [
        "adresse relevée il y a plus de 6 mois",
        { addressObservedAt: "2026-04-01T10:00:00Z" },
        "address_stale",
      ],
      ["vente trop proche", { saleDate: "2026-11-10T10:00:00Z" }, "sale_too_soon"],
      ["adresse exclue", { identityExcluded: true }, "identity_excluded"],
      ["réponse récente", { lastReplyAt: "2026-10-30T10:00:00Z" }, "reply_pause"],
    ] as const)("mêmes règles que les autres : %s", (_label, facts, code) => {
      expect(verdict({ ...court, ...facts }, open)).toEqual({ ok: false, code });
    });
  });

  it("une panne DNS (inconnu) ne bloque pas", () => {
    expect(verdict({ mailDomain: "unknown" })).toEqual({ ok: true });
  });

  it("la pause de 90 jours se lève après 90 jours, celle de 6 mois après 6 mois", () => {
    expect(verdict({ lastReplyAt: "2026-07-01T10:00:00Z" })).toEqual({ ok: true });
    expect(verdict({ silentSendsInSixMonths: 1, lastSendAt: "2026-10-01T10:00:00Z" })).toEqual({
      ok: true,
    });
    expect(verdict({ silentSendsInSixMonths: 2, lastSendAt: "2026-04-01T10:00:00Z" })).toEqual({
      ok: true,
    });
  });

  describe("délai d'information de l'article 14", () => {
    it("accepte une adresse enregistrée il y a moins de 30 jours", () => {
      expect(verdict({ contactFirstRecordedAt: "2026-10-20T10:00:00Z" })).toEqual({ ok: true });
      expect(verdict({ contactFirstRecordedAt: "2026-11-02T10:00:00Z" })).toEqual({ ok: true });
    });
    it("refuse quand la date du premier enregistrement est absente (règle invérifiable)", () => {
      expect(verdict({ contactFirstRecordedAt: null })).toEqual({
        ok: false,
        code: "art14_unknown",
      });
      expect(verdict({ contactFirstRecordedAt: null, alreadyInformed: true })).toEqual({
        ok: true,
      });
    });
    it.each(["", "infinity", "date illisible"])("refuse une date illisible (%j)", (date) => {
      expect(verdict({ contactFirstRecordedAt: date })).toEqual({
        ok: false,
        code: "art14_unknown",
      });
    });
    it("refuse une adresse enregistrée depuis plus de 30 jours et jamais informée", () => {
      expect(verdict({ contactFirstRecordedAt: "2026-09-01T10:00:00Z" })).toEqual({
        ok: false,
        code: "art14_window_expired",
      });
    });
    it("accepte une adresse ancienne dont la personne a déjà été informée", () => {
      expect(
        verdict({ contactFirstRecordedAt: "2026-09-01T10:00:00Z", alreadyInformed: true }),
      ).toEqual({ ok: true });
    });
    it("la règle n'est plus désactivable et son délai ne dépasse jamais 90 jours (décision du 14/11/2026)", () => {
      expect(AUTOPILOT_ART14_MAX_DAYS).toBe(90);
      const expired = { ok: false, code: "art14_window_expired" };
      // Adresse relevée il y a 125 jours : une valeur antérieure à la contrainte de la base (120 ou 365 jours,
      // règle coupée) reste sans effet, le délai appliqué ne dépasse pas 90 jours.
      const old = { contactFirstRecordedAt: "2026-07-01T10:00:00Z" };
      expect(verdict(old, { art14MaxAgeDays: 120 })).toEqual(expired);
      expect(verdict(old, { art14MaxAgeDays: 365 })).toEqual(expired);
      expect(verdict(old, { art14RuleEnabled: false })).toEqual(expired);
      // Adresse relevée il y a 63 jours : admise à 90 jours, refusée au délai par défaut de 30.
      const twoMonths = { contactFirstRecordedAt: "2026-09-01T10:00:00Z" };
      expect(verdict(twoMonths, { art14MaxAgeDays: 90 })).toEqual({ ok: true });
      expect(verdict(twoMonths, { art14MaxAgeDays: 30 })).toEqual(expired);
      // Un délai plus court s'applique.
      const recent = { contactFirstRecordedAt: "2026-10-31T10:00:00Z" };
      expect(verdict(recent, { art14MaxAgeDays: 2 })).toEqual(expired);
    });
  });

  describe("tri préalable de la file (sans examen coûteux)", () => {
    const early = (facts: Partial<AutopilotCandidateFacts>, s: Partial<AutopilotSettings> = {}) =>
      autopilotQueueRefusal({ ...ok, ...facts }, settings(s), NOW);

    it.each([
      ["messagerie grand public", { consumerDomain: true }, {}, "consumer_domain"],
      [
        "adresse Licitor décodée, réglage fermé",
        { licitorDecoded: true },
        {},
        "licitor_decoded_refused",
      ],
      [
        "audience dans moins de 10 jours",
        { saleDate: "2026-11-10T10:00:00Z" },
        {},
        "sale_too_soon",
      ],
      ["date de vente inconnue", { saleDate: null }, {}, "sale_undated"],
      ["identité incomplète", { identityComplete: false }, {}, "identity_incomplete"],
      ["brouillon d'un administrateur", { humanDraftExists: true }, {}, "admin_draft_exists"],
      [
        "adresse enregistrée il y a 31 jours, jamais informée",
        { contactFirstRecordedAt: "2026-10-03T09:30:00Z" },
        {},
        "art14_window_expired",
      ],
    ] as const)(
      "%s : écarté par la file avec le motif de la vérification complète",
      (_n, facts, s, code) => {
        expect(early(facts, s)).toBe(code);
        expect(verdict(facts, s)).toEqual({ ok: false, code });
      },
    );

    it("n'écarte jamais ce que la vérification complète admet", () => {
      expect(early({})).toBeNull();
      expect(early({ licitorDecoded: true }, { allowLicitorDecoded: true })).toBeNull();
      expect(verdict({ licitorDecoded: true }, { allowLicitorDecoded: true })).toEqual({
        ok: true,
      });
    });

    describe("article 14 dans la file", () => {
      const old = { contactFirstRecordedAt: "2026-10-03T09:30:00Z" };
      it("adresse enregistrée il y a 29 jours : non écartée", () => {
        expect(early({ contactFirstRecordedAt: "2026-10-05T09:30:00Z" })).toBeNull();
      });
      it("déjà informée, ou envois précédents non lus : non écartée (la vérification complète décide)", () => {
        expect(early({ ...old, alreadyInformed: true })).toBeNull();
        expect(verdict({ ...old, alreadyInformed: true })).toEqual({ ok: true });
        expect(early({ ...old, alreadyInformed: undefined })).toBeNull();
      });
      it("règle non désactivable et délai plafonné à 90 jours, comme la vérification complète (J9)", () => {
        expect(early(old, { art14RuleEnabled: false })).toBe("art14_window_expired");
        expect(verdict(old, { art14RuleEnabled: false })).toEqual({
          ok: false,
          code: "art14_window_expired",
        });
        // Adresse relevée il y a 125 jours : un délai enregistré de 365 jours reste plafonné à 90.
        const veryOld = { contactFirstRecordedAt: "2026-07-01T10:00:00Z" };
        expect(early(veryOld, { art14MaxAgeDays: 365 })).toBe("art14_window_expired");
        expect(early(old, { art14MaxAgeDays: 90 })).toBeNull();
      });
      it("date inconnue du registre : non écartée, l'examen enregistre l'adresse avant de la lire", () => {
        expect(early({ contactFirstRecordedAt: null })).toBeNull();
        expect(early({ contactFirstRecordedAt: undefined })).toBeNull();
      });
    });
  });
});

describe("arrêt automatique", () => {
  it("rien à signaler sur des compteurs vides", () => {
    expect(evaluateAutopilotSafety(stats())).toEqual({ stop: null, pause: null, warnings: [] });
  });

  it.each([
    [
      "une plainte sur les 100 premiers envois",
      { autopilotTotal: 40, first100Complaints: 1 },
      "complaint",
    ],
    [
      "deux plaintes sur 14 jours après les 100 premiers envois",
      { autopilotTotal: 150, complaints14d: 2 },
      "complaints_14d",
    ],
    [
      "3 rebonds définitifs sur les 30 premiers envois",
      { first30PermanentBounces: 3 },
      "bounce_early",
    ],
    [
      "3 % de rebonds définitifs sur 100 envois mûrs",
      { matureTotal: 100, maturePermanentBounces: 3 },
      "bounce_rate",
    ],
    ["2 rejets de politique ou de contenu en 7 jours", { rejected7d: 2 }, "policy_rejections"],
    [
      "remis sous 95 % sur 24 h (20 envois)",
      { last24hSent: 20, last24hDelivered: 18 },
      "delivery_rate",
    ],
    [
      "6 % d'oppositions sur 14 jours (au moins 3)",
      { oppositions14d: 3, sent14d: 40 },
      "oppositions",
    ],
    ["3 erreurs d'API consécutives", { consecutiveApiErrors: 3 }, "api_errors"],
    ["un envoi à vérifier", { unverifiedOpen: 1 }, "unverified_send"],
    ["échec de domaine ou de quota côté fournisseur", { last24hFailed: 1 }, "email_failed"],
  ])("arrête : %s", (_label, overrides, code) => {
    expect(evaluateAutopilotSafety(stats(overrides)).stop).toEqual({ code });
  });

  it.each([
    [
      "2 plaintes avant 100 envois ne comptent pas comme la règle des 14 jours",
      { autopilotTotal: 50, complaints14d: 2 },
    ],
    ["2 rebonds sur 30", { first30PermanentBounces: 2 }],
    ["2,9 % de rebonds sur 100 envois mûrs", { matureTotal: 100, maturePermanentBounces: 2 }],
    ["un seul rejet", { rejected7d: 1 }],
    ["remis à 95 % sur 20 envois", { last24hSent: 20, last24hDelivered: 19 }],
    ["19 envois seulement : pas de taux de remise", { last24hSent: 19, last24hDelivered: 0 }],
    ["2 oppositions seulement", { oppositions14d: 2, sent14d: 10 }],
    ["2 erreurs d'API", { consecutiveApiErrors: 2 }],
  ])("n'arrête pas : %s", (_label, overrides) => {
    expect(evaluateAutopilotSafety(stats(overrides)).stop).toBeNull();
  });

  it("met le pilote en pause 24 h quand 20 % des envois sont retardés", () => {
    expect(evaluateAutopilotSafety(stats({ last24hSent: 10, last24hDelayed: 2 })).pause).toEqual({
      code: "delayed_24h",
      hours: 24,
    });
    expect(evaluateAutopilotSafety(stats({ last24hSent: 10, last24hDelayed: 1 })).pause).toBeNull();
    expect(evaluateAutopilotSafety(stats({ last24hSent: 4, last24hDelayed: 4 })).pause).toBeNull();
  });

  it("alerte à la moitié des seuils d'arrêt", () => {
    const verdict = evaluateAutopilotSafety(
      stats({
        first30PermanentBounces: 2,
        rejected7d: 1,
        consecutiveApiErrors: 2,
        oppositions14d: 2,
        sent14d: 40,
        last24hSent: 10,
        last24hDelayed: 1,
      }),
    );
    expect(verdict.stop).toBeNull();
    expect(verdict.warnings.sort()).toEqual(
      ["api_errors", "bounce_early", "delayed_24h", "oppositions", "policy_rejections"].sort(),
    );
  });
});

describe("lecture des compteurs de la base", () => {
  it("tolère les champs absents ou invalides", () => {
    expect(parseAutopilotStats(null).sentTodayTotal).toBe(0);
    const parsed = parseAutopilotStats({
      sent_today_total: 4,
      today_by_domain: { "a.fr": 1, "b.fr": "x" },
      weeks: [{ week: 0, sent: 3, complaints: 0, permanent_bounces: 1 }],
      last_send_at: "2026-11-03T08:00:00Z",
    });
    expect(parsed).toMatchObject({
      sentTodayTotal: 4,
      todayByDomain: { "a.fr": 1, "b.fr": 0 },
      lastSendAt: "2026-11-03T08:00:00Z",
    });
    expect(parsed.weeks).toEqual([{ week: 0, sent: 3, complaints: 0, permanent_bounces: 1 }]);
  });
});

describe("article 14 : délai appliqué selon le mode (relecture juridique du 23/11/2026)", () => {
  it("en réel, 30 jours au plus quel que soit le réglage ; en simulation, le réglage plafonné à 90", async () => {
    const { effectiveArt14MaxAgeDays } = await import("@/lib/information-agent/autopilot-rules");
    expect(effectiveArt14MaxAgeDays({ mode: "live", art14MaxAgeDays: 90 })).toBe(30);
    expect(effectiveArt14MaxAgeDays({ mode: "live", art14MaxAgeDays: 20 })).toBe(20);
    expect(effectiveArt14MaxAgeDays({ mode: "simulation", art14MaxAgeDays: 90 })).toBe(90);
    expect(effectiveArt14MaxAgeDays({ mode: "simulation", art14MaxAgeDays: 365 })).toBe(90);
    expect(effectiveArt14MaxAgeDays({ art14MaxAgeDays: 60 })).toBe(60);
  });
});

describe("file de l'agent", () => {
  it("la base écarte de la tête de file les ventes que le délai minimal du pilote refuse", () => {
    const directory = join(process.cwd(), "supabase/migrations");
    const queue = readdirSync(directory)
      .sort()
      .map((file) => readFileSync(join(directory, file), "utf8"))
      .filter((sql) =>
        sql.includes("create or replace function public.admin_information_agent_queue("),
      )
      .at(-1);
    const days = /interval '(\d+) days', true\) as is_too_soon/.exec(queue ?? "")?.[1];
    expect(Number(days)).toBe(AUTOPILOT_MIN_DAYS_BEFORE_SALE);
  });
});

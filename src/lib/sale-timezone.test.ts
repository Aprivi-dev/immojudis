import { describe, expect, it } from "vitest";
import { saleDeadline } from "@/components/SalePublicDeadline";
import { listingDate as cardDate } from "@/components/search/listing-text";
import { mapTribunalSaleRows } from "@/lib/tribunal-pages.server";
import { audienceReminderFor } from "@/lib/sale-reminders";
import { buildSaleReminderMessage } from "@/lib/sale-reminder-emails";
import { upcomingAudienceFor } from "@/lib/weekly-digest";
import { buildWeeklyDigestMessage } from "@/lib/weekly-digest-emails";
import { groupDepartmentSalesByWeek, isSaleToday, saleDateBlock } from "./department-pages";
import { buildPlanning, plannedSales } from "./favorite-planning";
import { formatDateTime, formatDueDate } from "./format";
import { listingSaleStatus, saleTimeConflict } from "./listing-evidence";
import { buildTribunalPilot } from "./professional-pilot-tribunal";
import { reportSaleSchedule } from "./report-sale-schedule";
import { buildSaleCalendarFile, type SaleCalendarRow } from "./sale-calendar";
import { resolveSaleCountdownTarget, saleDeadlineCalendarDays } from "./sale-countdown";
import { buildStructuredDescription } from "./sale-description";
import { listingDate, saleMoment } from "./sale-listing";
import { localTimeNote, readTimeZone, saleTimeZone } from "./sale-timezone";
import { isPastDueDate, saleClosesAt, saleDueDate } from "./sale-window";
import { buildSaleComparisonSnapshot, toComparedSale } from "./search/sale-comparison";
import { saleDisplayTime, saleHeadingSubtitle, saleHearingTime, saleStructuredData } from "./seo";
import type { AuctionSale } from "./types";
import { mapHearingRows, type UpcomingHearingRow } from "./upcoming-hearings";
import { visitSlots } from "./visit-slots";

const CAYENNE = "America/Cayenne";
/** 9 h 30 à Cayenne, 13 h 30 à Paris. */
const HEARING = "2027-01-14T12:30:00Z";
const NOW = new Date("2027-01-07T15:00:00Z");

const sale = (overrides: Partial<AuctionSale> = {}) =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    status: "upcoming",
    sale_date: HEARING,
    sale_venue_type: "tribunal",
    sale_procedure: { sale_timezone: CAYENNE },
    ...overrides,
  }) as AuctionSale;

const calendarRow = (overrides: Partial<SaleCalendarRow> = {}): SaleCalendarRow => ({
  id: "11111111-1111-4111-8111-111111111111",
  exportable: true,
  sale_date: HEARING,
  date_only: false,
  property_type: "house",
  city: "Alphaville",
  tribunal_name: "TJ Alphaville",
  tribunal_city: "Alphaville",
  updated_at: null,
  sale_procedure: { sale_timezone: CAYENNE },
  ...overrides,
});

/** Offres en ligne en Guadeloupe, closes le 20 à 23 h 59 : le 21 à 4 h 59 à Paris. */
const ONLINE = sale({
  sale_date: "2027-01-10T14:00:00Z",
  sale_venue_type: "online",
  sale_procedure: {
    sale_timezone: "America/Guadeloupe",
    sale_window: { opens_at: "2027-01-10T14:00:00Z", closes_at: "2027-01-21T03:59:00Z" },
  },
});

describe("fuseau enregistré avec la vente", () => {
  it.each([undefined, null, "", 4, "Europe/Paris", "Lieu/Inconnu"])("%s : Paris", (value) => {
    expect(readTimeZone(value)).toBeUndefined();
  });

  it("n'est jamais déduit du département : sans fuseau, l'heure reste celle de Paris", () => {
    const old = sale({ department: "973", sale_procedure: null });
    expect(saleTimeZone(old)).toBeUndefined();
    expect(saleHeadingSubtitle(old, "tribunal")).toContain("14 janvier 2027 à 13 h 30");
  });
});

describe("vente d'outre-mer : heure du lieu", () => {
  it("l'écrit sur la fiche, la page publique, la pastille et les cartes", () => {
    expect(listingDate(HEARING, CAYENNE)).toBe("14 janvier 2027 à 9 h 30");
    expect(saleHeadingSubtitle(sale(), "tribunal")).toContain(
      "14 janvier 2027 à 9 h 30 (heure locale)",
    );
    expect(saleDeadline(sale(), new Date("2027-01-14T10:00:00Z"))?.label).toBe(
      "Aujourd’hui à 9 h 30 (heure locale)",
    );
    expect(cardDate(sale(), NOW).text).toBe("14 janvier 2027");
  });

  it("l'écrit dans les emails de rappel et le récapitulatif de la semaine", () => {
    expect(audienceReminderFor(calendarRow(), NOW)?.item.detail).toContain(
      "à 9 h 30 (heure locale)",
    );
    expect(upcomingAudienceFor(calendarRow(), NOW)?.item.detail).toContain(
      "à 9 h 30 (heure locale)",
    );
  });

  it.each([
    ["outre-mer", calendarRow(), "à 9 h 30 (heure locale)", true],
    ["métropole", calendarRow({ sale_procedure: null }), "à 13 h 30", false],
  ])("emails d'une vente %s, en texte et en HTML", (_label, row, shown, noted) => {
    const common = {
      userId: "22222222-2222-4222-8222-222222222222",
      recipientEmail: "client@example.test",
      from: "Immojudis <alertes@example.test>",
      appUrl: "https://immojudis.example",
      now: NOW,
      env: { SUPABASE_SERVICE_ROLE_KEY: "secret-de-test" },
    };
    const messages = [
      buildSaleReminderMessage({ ...common, items: [audienceReminderFor(row, NOW)!.item] }),
      buildWeeklyDigestMessage({
        ...common,
        content: {
          audiences: [upcomingAudienceFor(row, NOW)!.item],
          audiencesMore: 0,
          changes: [],
          changesMore: 0,
          newSales: { departments: [], total: 0, items: [] },
          hasAlert: true,
        },
      }),
    ];
    for (const version of messages.flatMap(({ text, html }) => [text, html])) {
      expect(version).toContain(shown);
      expect(version.includes("heure locale")).toBe(noted);
    }
  });

  it("l'écrit sur les pages des audiences, des tribunaux et des départements", () => {
    const row = { ...calendarRow(), department: "973", tribunal_code: "t", total_count: 1 };
    expect(mapHearingRows([row as unknown as UpcomingHearingRow])[0]).toMatchObject({
      dayKey: "2027-01-14",
      time: "9 h 30 (heure locale)",
    });
    const [listed] = mapTribunalSaleRows([
      {
        ...row,
        starting_price_eur: 1,
        surface_m2: 1,
        status: "upcoming",
        source_group: row.id,
      },
    ]);
    expect(saleHearingTime(listed.saleDate, listed.timeZone)).toBe("9 h 30");
  });

  it("l'écrit dans le rapport, et à Paris pour un rapport enregistré avant", () => {
    expect(reportSaleSchedule({ saleDate: HEARING, saleTimeZone: CAYENNE })[0].value).toBe(
      "14 janvier 2027 à 9 h 30 (heure locale)",
    );
    expect(reportSaleSchedule({ saleDate: HEARING })[0].value).toBe("14 janvier 2027 à 13 h 30");
  });

  it("compare l'heure du texte source à celle du lieu", () => {
    const text = (hour: string) =>
      sale({ source_description: `Adjudication le 14 janvier 2027 à ${hour}` });
    expect(saleTimeConflict(text("9h30"))).toBeNull();
    expect(saleTimeConflict(text("13h30"))).not.toBeNull();
  });

  it("garde l'instant exact dans l'agenda et les données structurées", () => {
    const file = buildSaleCalendarFile(calendarRow(), { origin: "https://example.test", now: NOW });
    expect(file?.body).toContain("DTSTART:20270114T123000Z");
    const court = sale({ tribunal_name: "TJ Alphaville", city: "Alphaville" });
    const data = saleStructuredData(court, "tribunal", { origin: "https://example.test" });
    expect(JSON.stringify(data)).toContain('"startDate":"2027-01-14T12:30:00.000Z"');
  });

  it("lit l'heure d'une visite sur place", () => {
    expect(visitSlots("2027-01-08 à 10:00", CAYENNE)).toEqual([
      { kind: "instant", at: new Date("2027-01-08T13:00:00Z") },
    ]);
  });

  it("garde le jour d'une date sans heure, écrite à minuit UTC", () => {
    const day = "2027-01-14T00:00:00Z";
    expect(formatDateTime(day, "—", CAYENNE)).toBe(formatDateTime(day));
    expect(saleHearingTime(day, CAYENNE)).toBeNull();
    expect(saleDateBlock(day, CAYENNE)).toEqual({ day: "14", month: "janv." });
    const target = resolveSaleCountdownTarget(sale({ sale_date: "2027-01-14" }));
    // Le jour finit à minuit sur place : 3 h UTC le lendemain.
    expect(target).toMatchObject({
      dateOnly: "2027-01-14",
      target: new Date("2027-01-15T03:00:00Z"),
    });
  });
});

describe("clôture d'outre-mer : jour du lieu", () => {
  const due = saleDueDate(ONLINE);

  it("se lit le même jour sur les cartes, les listes et les comparaisons", () => {
    expect(saleClosesAt(ONLINE)).toBe("2027-01-20T23:59:00-04:00");
    expect(formatDueDate(due)).toBe("Clôture le 20 janvier 2027");
    expect(cardDate(ONLINE, NOW)).toMatchObject({ text: "20 janvier 2027", closing: true });
    const compared = toComparedSale(ONLINE, saleClosesAt(ONLINE));
    const saved = buildSaleComparisonSnapshot([compared]).items[0];
    expect(saved.timeZone).toBe("America/Guadeloupe");
  });

  it("compte les jours civils du lieu", () => {
    // 22 h le 20 en Guadeloupe, déjà le 21 à Paris.
    const evening = new Date("2027-01-21T02:00:00Z");
    expect(isPastDueDate(due, evening)).toBe(false);
    expect(saleDeadlineCalendarDays(resolveSaleCountdownTarget(ONLINE)!, evening)).toBe(0);
    expect(listingSaleStatus(ONLINE, evening)).toBe("Enchères en cours");
    const planning = buildPlanning({
      now: evening,
      sales: plannedSales({
        favorites: [{ saleId: ONLINE.id, sale: ONLINE }] as never,
        unavailableSaleIds: [],
        unlocked: [],
      }),
    });
    expect(planning.dated[0]).toMatchObject({
      dayKey: "2027-01-20",
      daysUntil: 0,
      time: "23 h 59 (heure locale)",
    });
  });

  it("achève le jour précédent à minuit pile sur place", () => {
    const midnight = sale({
      ...ONLINE,
      sale_procedure: {
        ...ONLINE.sale_procedure,
        sale_window: { opens_at: "2027-01-10T14:00:00Z", closes_at: "2027-01-21T04:00:00Z" },
      },
    });
    expect(saleClosesAt(midnight)).toBe("2027-01-20");
  });

  it("range la vente dans la semaine et le jour de son lieu", () => {
    // Dimanche 17 à 22 h en Guadeloupe, lundi 18 à Paris.
    const saleDate = "2027-01-18T02:00:00Z";
    const timeZone = "America/Guadeloupe";
    const weeks = groupDepartmentSalesByWeek(
      [{ id: "a", saleDate, timeZone, status: "scheduled" } as never],
      NOW,
    );
    expect(weeks[0].key).toBe("2027-01-11");
    expect(isSaleToday(saleDate, timeZone, new Date("2027-01-17T12:00:00Z"))).toBe(true);
  });
});

describe("clôture à minuit UTC", () => {
  /** Offres closes le 14 à 20 h en Martinique, soit minuit UTC le 15. */
  const EVENING = sale({
    sale_date: "2027-01-05T13:00:00Z",
    sale_venue_type: "online",
    sale_procedure: {
      sale_timezone: "America/Martinique",
      sale_window: { opens_at: "2027-01-05T13:00:00Z", closes_at: "2027-01-15T00:00:00Z" },
    },
  });
  const due = saleDueDate(EVENING);

  it("garde l'heure et le jour du lieu sur tous les écrans", () => {
    expect(formatDueDate(due)).toBe("Clôture le 14 janvier 2027");
    expect(cardDate(EVENING, NOW).text).toBe("14 janvier 2027");
    expect(saleMoment(due.date, due.timeZone)).toBe("14 janvier 2027 à 20 h 00 (heure locale)");
    expect(buildStructuredDescription(EVENING, NOW)).toContain(
      "clôturent le 14 janvier 2027 à 20 h 00 (heure locale).",
    );
    expect(
      reportSaleSchedule({
        saleTimeZone: "America/Martinique",
        saleWindow: EVENING.sale_procedure!.sale_window,
      })[1].value,
    ).toBe("14 janvier 2027 à 20 h 00 (heure locale)");
    expect(resolveSaleCountdownTarget(EVENING)).toMatchObject({
      target: new Date("2027-01-15T00:00:00Z"),
      dateOnly: undefined,
    });
  });

  it("s'écrit sous le titre de la fiche au jour du lieu", () => {
    const subtitle = saleHeadingSubtitle(EVENING, "notary", { closesAt: saleClosesAt(EVENING) });
    expect(subtitle).toMatch(/· clôture le 14 janvier 2027 à 20 h 00 \(heure locale\)$/);
  });

  it("est passée à son heure", () => {
    expect(isPastDueDate(due, new Date("2027-01-14T23:59:00Z"))).toBe(false);
    expect(isPastDueDate(due, new Date("2027-01-15T00:00:00Z"))).toBe(true);
  });

  it("reste celle de la vente quand la date de vente est cette clôture", () => {
    const dated = { ...EVENING, sale_date: "2027-01-15T00:00:00Z" };
    expect(saleClosesAt(dated)).toBe("2027-01-14T20:00:00-04:00");
  });

  it("reste un jour sans heure en métropole, comme une date de vente ou une ouverture", () => {
    const paris = sale({
      ...EVENING,
      sale_procedure: { sale_window: EVENING.sale_procedure!.sale_window },
    });
    expect(saleClosesAt(paris)).toBe("2027-01-15T00:00:00Z");
    expect(saleMoment(saleClosesAt(paris), undefined)).toBe("15 janvier 2027");
    expect(saleMoment("2027-01-15T00:00:00Z", "America/Martinique")).toBe("15 janvier 2027");
  });
});

describe("mention « heure locale »", () => {
  it("suit une heure d'outre-mer, jamais un jour seul ni une heure de métropole", () => {
    expect(localTimeNote(HEARING, CAYENNE)).toBe(" (heure locale)");
    expect(localTimeNote("2027-01-14T00:00:00Z", CAYENNE)).toBe("");
    expect(localTimeNote("2027-01-14", CAYENNE)).toBe("");
    expect(localTimeNote("bientôt", CAYENNE)).toBe("");
    expect(localTimeNote(HEARING, undefined)).toBe("");
    expect(saleDisplayTime(HEARING)).toBe("13 h 30");
  });

  it("figure dans les dossiers de préparation, à l'heure du lieu", () => {
    const court = sale({
      source_url: "https://example.test/annonce",
      visit_dates: ["2027-01-08T13:00:00+00:00"],
    });
    expect(buildTribunalPilot(court).milestones.map(({ date }) => date)).toEqual([
      "14 janvier 2027 à 9 h 30 (heure locale)",
      "8 janvier 2027 à 10 h 00",
    ]);
  });
});

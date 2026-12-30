// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExcludedPointsReview } from "@/components/sale-detail/ExcludedPointsReview";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { EXCLUDED_POINTS, type ExcludedPoint } from "@/lib/excluded-points-list";
import type { AuctionSale, SaleRisk } from "@/lib/types";

import {
  ExcludedPointsControls,
  excludedNoteFor,
  hiddenSalesText,
  rowFilterFor,
  type HiddenSales,
} from "./ExcludedPointsSearch";

const REMINDER =
  "Filtre établi d’après ce que nous relevons automatiquement dans l’annonce et les pièces : il peut laisser passer ou masquer une vente à tort. Une vente dont l’annonce ne dit rien sur un point reste affichée.";

const risk = (risk_label: string, severity = 3): SaleRisk => ({
  risk_type: risk_label,
  risk_label,
  severity,
  evidence: null,
});

/** Une vente telle que la fiche la lit (procédure dans les blocs des sources), à venir. */
function saleWith(patch: Partial<AuctionSale>, framework = "judicial_seizure"): AuctionSale {
  const blocks = EXAMPLE_SALE.source_blocks as Record<string, unknown>;
  return {
    ...EXAMPLE_SALE,
    sale_legal_framework: framework,
    source_blocks: {
      ...blocks,
      sale_procedure: {
        ...(blocks.sale_procedure as Record<string, unknown>),
        legal_framework: framework,
      },
    },
    ...patch,
  } as AuctionSale;
}

/** La même vente telle que la liste la lit : colonnes de la carte de résultat, sans blocs des sources. */
function cardOf(sale: AuctionSale): AuctionSale {
  const {
    id,
    occupancy_status,
    sale_legal_framework,
    sale_venue_type,
    sale_verification_status,
    risks,
    status,
    sale_date,
  } = sale;
  return {
    id,
    occupancy_status,
    sale_legal_framework,
    sale_venue_type,
    sale_verification_status,
    risks,
    status,
    sale_date,
  } as AuctionSale;
}

const blockedOccupancy: AiReviewProjectionReadModel[] = [
  {
    auction_sale_id: EXAMPLE_SALE.id,
    field_key: "property.occupancy_status",
    review_state: "unverified",
    citation_status: "unverified",
    is_publishable: false,
    source_name: null,
    source_url: null,
  },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-01T10:00:00+02:00"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("compteur du filtre", () => {
  it.each<[HiddenSales, string]>([
    [0, "Aucune vente masquée"],
    [1, "1 vente masquée selon vos points à écarter"],
    [12, "12 ventes masquées selon vos points à écarter"],
    [1234, `${(1234).toLocaleString("fr-FR")} ventes masquées selon vos points à écarter`],
    [
      null,
      "Filtre incomplet : la recherche compte trop de ventes. Précisez vos critères pour appliquer vos points à écarter.",
    ],
    ["unavailable", "Nombre de ventes masquées indisponible pour le moment."],
  ])("%s : « %s »", (hidden, text) => {
    expect(hiddenSalesText(hidden)).toBe(text);
  });
});

describe("interrupteur de la barre de la liste", () => {
  const off = { hide: false, hideUnknownOccupancy: false };
  const on = { hide: true, hideUnknownOccupancy: false };

  it("désactivé : l'interrupteur seul ; un clic demande le masquage", () => {
    const onChange = vi.fn();
    render(
      <ExcludedPointsControls
        points={["occupied"]}
        state={off}
        hidden={undefined}
        onChange={onChange}
      />,
    );
    const toggle = screen.getByRole("switch", {
      name: "Masquer les ventes qui ont un de mes points à écarter",
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    // Zone annoncée déjà montée, vide : le compte de l'activation y sera annoncé.
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByText(REMINDER)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ hide: true, hideUnknownOccupancy: false });
  });

  it("la zone annoncée reste la même à l'activation : seul son texte change", () => {
    const props = { points: ["occupied"] as ExcludedPoint[], onChange: vi.fn() };
    const view = render(<ExcludedPointsControls {...props} state={off} hidden={undefined} />);
    const status = screen.getByRole("status");
    view.rerender(<ExcludedPointsControls {...props} state={on} hidden={3} />);
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("3 ventes masquées selon vos points à écarter");
  });

  it("activé : le compteur, la case des occupations non précisées et le rappel", () => {
    const onChange = vi.fn();
    render(
      <ExcludedPointsControls
        points={["rented", "easement"]}
        state={on}
        hidden={12}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "12 ventes masquées selon vos points à écarter",
    );
    const reminder = screen.getByText(REMINDER);
    expect(screen.getByRole("switch").getAttribute("aria-describedby")).toBe(reminder.id);
    const unknown = screen.getByRole("checkbox", {
      name: "Masquer aussi les ventes dont l’occupation n’est pas précisée",
    });
    fireEvent.click(unknown);
    expect(onChange).toHaveBeenCalledWith({ hide: true, hideUnknownOccupancy: true });
  });

  it("activé sans point d'occupation coché : pas de case des inconnus", () => {
    render(
      <ExcludedPointsControls
        points={["judicial_partition", "asbestos"]}
        state={on}
        hidden={0}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Aucune vente masquée");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("activé, compte en cours : aucun chiffre en attendant", () => {
    render(
      <ExcludedPointsControls
        points={["occupied"]}
        state={on}
        hidden={undefined}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("filtre de la liste", () => {
  const rows = [
    { id: "libre", occupancy_status: "vacant" },
    { id: "occupe", occupancy_status: "occupied" },
    { id: "loue", occupancy_status: "rented" },
    { id: "non-precise", occupancy_status: "unknown" },
    { id: "vide", occupancy_status: null },
  ] as AuctionSale[];
  const kept = (points: ExcludedPoint[], hideUnknownOccupancy: boolean, from = rows) =>
    rowFilterFor(points, { hide: true, hideUnknownOccupancy })!
      .keep(from)
      .map((sale) => sale.id);

  it("deux réglages qui ne masquent pas les mêmes ventes ne partagent pas leurs lectures", () => {
    const key = (points: ExcludedPoint[], hideUnknownOccupancy: boolean) =>
      rowFilterFor(points, { hide: true, hideUnknownOccupancy })!.key;
    expect(key(["occupied"], true)).not.toBe(key(["occupied"], false));
    expect(key(["occupied"], false)).not.toBe(key(["rented"], false));
    expect(key(["occupied", "easement"], true)).toBe(key(["occupied", "easement"], true));
    // Même réglage, points reçus dans un autre ordre : même clé.
    expect(key(["easement", "occupied"], false)).toBe(key(["occupied", "easement"], false));
  });

  it("sa clé ne nomme aucun point", () => {
    const every = [...EXCLUDED_POINTS];
    const key = rowFilterFor(every, { hide: true, hideUnknownOccupancy: true })!.key;
    for (const point of every) expect(key).not.toContain(point);
  });

  it("désactivé : aucun filtre", () => {
    expect(rowFilterFor(["occupied"], { hide: false, hideUnknownOccupancy: true })).toBeUndefined();
  });

  it("masque les ventes contraires, garde les inconnues", () => {
    expect(kept(["occupied"], false)).toEqual(["libre", "non-precise", "vide"]);
  });

  it("case des inconnus : masque aussi les occupations non précisées", () => {
    expect(kept(["occupied"], true)).toEqual(["libre"]);
    // « Bien loué » : un bien seulement « occupé » est inconnu pour ce point, masqué avec la case.
    expect(kept(["rented"], false)).toEqual(["libre", "occupe", "non-precise", "vide"]);
    expect(kept(["rented"], true)).toEqual(["libre"]);
  });

  it("case des inconnus sans point d'occupation : sans effet sur les autres points", () => {
    const withRisks = rows.map((row) =>
      row.id === "occupe" ? { ...row, risks: [risk("amiante")] } : row,
    );
    expect(kept(["asbestos", "judicial_partition"], true, withRisks)).toEqual([
      "libre",
      "loue",
      "non-precise",
      "vide",
    ]);
  });

  it("juge les risques relus : la servitude relevée masque, l'absence de lecture garde", () => {
    const withRisks = [
      { ...rows[0], risks: [risk("servitude")] },
      { ...rows[1], risks: [] },
      ...rows.slice(2),
    ];
    expect(kept(["easement"], false, withRisks)).toEqual(["occupe", "loue", "non-precise", "vide"]);
  });

  it("« Aucune visite annoncée » ne masque rien depuis la liste", () => {
    expect(kept(["no_visit"], true)).toEqual(rows.map((row) => row.id));
  });
});

describe("même verdict sur la fiche et sur la carte de résultat", () => {
  const POINTS: ExcludedPoint[] = [
    "occupied",
    "rented",
    "judicial_partition",
    "no_visit",
    "major_works_or_defects",
    "easement",
    "asbestos",
  ];

  /** Les points que le bilan de la fiche dit contraires, sous la forme de la ligne de la carte. */
  function ficheNote(sale: AuctionSale, occupancyBlocked: boolean): string | null {
    render(
      <ExcludedPointsReview
        points={POINTS}
        sale={sale}
        dateBlocked={false}
        occupancyBlocked={occupancyBlocked}
      />,
    );
    const contrary = within(screen.getByRole("list"))
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.includes("Contraire à vos choix"))
      .map((item) => item.querySelector("strong")?.textContent);
    cleanup();
    return contrary.length ? `Contraire à vos choix : ${contrary.join(", ")}` : null;
  }

  it.each<[string, AuctionSale]>([
    ["bien libre, rien de relevé", saleWith({ occupancy_status: "vacant", risks: [] })],
    [
      "bien occupé, servitude",
      saleWith({ occupancy_status: "occupied", risks: [risk("servitude")] }),
    ],
    [
      "bien loué, amiante et gros travaux",
      saleWith({ occupancy_status: "rented", risks: [risk("amiante"), risk("travaux", 5)] }),
    ],
    [
      "licitation, occupation non précisée",
      saleWith({ occupancy_status: null, risks: [] }, "judicial_partition"),
    ],
  ])("%s", (_case, sale) => {
    const note = excludedNoteFor(POINTS);
    expect(note(cardOf(sale), undefined, "ready")).toBe(ficheNote(sale, false));
  });

  it("occupation en cours de vérification : ni la fiche ni la carte ne la disent contraire", () => {
    const sale = saleWith({ occupancy_status: "occupied", risks: [risk("servitude")] });
    const card = excludedNoteFor(POINTS)(cardOf(sale), blockedOccupancy, "ready");
    expect(card).toBe(ficheNote(sale, true));
    expect(card).toBe("Contraire à vos choix : Servitude");
  });

  it("occupation en cours de vérification : le filtre de la liste la masque quand même (occupation de la base)", () => {
    const sale = cardOf(saleWith({ occupancy_status: "occupied", risks: [] }));
    expect(excludedNoteFor(["occupied"])(sale, blockedOccupancy, "ready")).toBeNull();
    const filter = rowFilterFor(["occupied"], { hide: true, hideUnknownOccupancy: false })!;
    expect(filter.keep([sale])).toEqual([]);
  });
});

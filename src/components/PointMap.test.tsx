// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { DepartmentPointMap } from "@/components/departments/DepartmentPointMap";
import { departmentShape } from "@/lib/department-points.server";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import { PointCounts } from "./PointCounts";
import { PointMap } from "./PointMap";

afterEach(cleanup);

const GIRONDE = departmentShape("33")!;

function court(city: string) {
  const activity: PublicTribunalActivity = {
    code: city.toLowerCase(),
    name: city,
    searchName: `TJ ${city}`,
    city,
    department: "33",
    upcomingCount: 1,
    nextSaleDate: null,
    medianStartingPriceEur: null,
    houseCount: 0,
    apartmentCount: 0,
    otherCount: 0,
  } as PublicTribunalActivity;
  return { activity, path: `/tribunaux/${city.toLowerCase()}` };
}

describe("PointMap", () => {
  it("n'ajoute un second tracé que s'il y a des ventes à allumer", () => {
    const { container, rerender } = render(<PointMap shape={GIRONDE} />);
    expect(container.querySelectorAll("path")).toHaveLength(1);
    rerender(<PointMap shape={GIRONDE} sales={[[44.84, -0.58]]} />);
    expect(container.querySelectorAll("path")).toHaveLength(2);
    expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("DepartmentPointMap", () => {
  it("mène à la page de chaque tribunal nommé", () => {
    render(
      <DepartmentPointMap shape={GIRONDE} tribunals={[court("Bordeaux"), court("Libourne")]} />,
    );
    expect(screen.getByRole("link", { name: "Tribunal : Bordeaux" }).getAttribute("href")).toBe(
      "/tribunaux/bordeaux",
    );
    expect(screen.getByRole("link", { name: "Tribunal : Libourne" })).toBeTruthy();
  });

  it("tait le nom d'un tribunal qui couvrirait une vente", () => {
    const { container } = render(
      <DepartmentPointMap
        shape={GIRONDE}
        sales={[
          [44.92, -0.24],
          [44.84, -0.69],
        ]}
        tribunals={[court("Bordeaux")]}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelectorAll(".size-4")).toHaveLength(1);
  });

  it("garde le repère mais tait le nom d'un tribunal qui en couvrirait un autre", () => {
    const { container } = render(
      <DepartmentPointMap shape={GIRONDE} tribunals={[court("Bordeaux"), court("Bordeaux")]} />,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(container.querySelectorAll(".size-4")).toHaveLength(2);
  });
});

describe("PointCounts", () => {
  it("donne à chaque ligne son libellé, son nombre et l'unité lue", () => {
    render(
      <PointCounts
        width={300}
        unit={(value) => (value > 1 ? "ventes" : "vente")}
        items={[
          { key: "a", label: "Maisons", count: 12 },
          { key: "b", label: "Terrains", count: 1 },
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Maisons12 ventes",
      "Terrains1 vente",
    ]);
  });

  it("passe à une seconde rangée de points plutôt que de déborder", () => {
    const heightOf = (count: number) => {
      const { container } = render(
        <PointCounts width={300} unit={() => ""} items={[{ key: "a", label: "A", count }]} />,
      );
      return Number(container.querySelector("svg")!.getAttribute("height"));
    };
    expect(heightOf(20)).toBe(9);
    expect(heightOf(100)).toBeGreaterThan(9);
  });

  it("rétrécit toutes les lignes ensemble, sans en couper une, quand la place manque", () => {
    const { container } = render(
      <PointCounts
        width={300}
        unit={() => ""}
        items={[
          { key: "a", label: "A", count: 20 },
          { key: "b", label: "B", count: 10 },
        ]}
      />,
    );
    const [longest, , half] = container.querySelectorAll("svg");
    expect(longest.style.width).toBe("100%");
    expect(Number.parseFloat(half.style.width)).toBeCloseTo(50, -1);
    expect(half.style.height).toBe("auto");
  });
});

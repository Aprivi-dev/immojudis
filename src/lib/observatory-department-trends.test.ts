import { describe, expect, it } from "vitest";
import { departmentTrends } from "./observatory-department-trends";

describe("évolution des adjudications par département", () => {
  const trends = departmentTrends();
  const row = (code: string) => {
    const trend = trends.find(({ department }) => department.code === code)!;
    return [
      trend.firstAverage,
      trend.lastAverage,
      ...[trend.change, trend.changeLow, trend.changeHigh].map(Math.round),
    ];
  };

  it("ne garde que les départements d'au moins 100 adjudications par période, par volume récent", () => {
    expect(trends).toHaveLength(22);
    for (const { firstAverage, lastAverage } of trends) {
      expect(Math.min(firstAverage, lastAverage)).toBeGreaterThanOrEqual(50);
    }
    const volumes = trends.map(({ lastAverage }) => lastAverage);
    expect(volumes).toEqual([...volumes].sort((a, b) => b - a));
  });

  it("retrouve les évolutions et les intervalles du contrôle statistique", () => {
    expect(row("30")).toEqual([119, 60, -50, -61, -34]);
    expect(row("59")).toEqual([228, 120, -47, -56, -36]);
    expect(row("06")).toEqual([255.5, 146.5, -43, -52, -32]);
    expect(row("13")).toEqual([205, 156.5, -24, -36, -9]);
    expect(row("75")).toEqual([129, 106.5, -17, -34, 3]);
  });
});

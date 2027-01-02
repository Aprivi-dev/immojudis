import { expect, it } from "vitest";
import { rectangle } from "@/test/land-report-fixtures";
import { landPhotoFrame } from "./land-photo";

it("le milieu du cadre est celui de la parcelle", () => {
  const { center, toImage } = landPhotoFrame([rectangle(2, 48, 2.0004, 48.0003)])!;
  expect(center[0]).toBeCloseTo(2.0002, 7);
  expect(center[1]).toBeCloseTo(48.00015, 7);
  expect(toImage(center).map(Math.round)).toEqual([360, 270]);
});

// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RollingAmount } from "@/components/sale-detail/RollingAmount";
import { formatPrice } from "@/lib/format";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = () => act(() => vi.runAllTimers());

/** Les roues en mouvement, de gauche à droite : position de départ et d'arrêt. */
const wheels = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>("[style*='--stop']"), (wheel) => [
    Number(wheel.style.getPropertyValue("--start")),
    Number(wheel.style.getPropertyValue("--stop")),
  ]);

describe("RollingAmount", () => {
  it("is plain text until the amount changes, and again once the digits have stopped", () => {
    const { container, rerender } = render(<RollingAmount amount={155_300} />);
    expect(container.childNodes).toHaveLength(1);
    expect(container.textContent).toBe(formatPrice(155_300));

    rerender(<RollingAmount amount={124_500} />);
    expect(wheels(container)).toEqual([
      [5, 2],
      [5, 4],
      [3, -5],
    ]);
    settle();
    expect(container.childNodes).toHaveLength(1);
    expect(container.textContent).toBe(formatPrice(124_500));
  });

  it("gives screen readers the new amount as soon as it changes, once", () => {
    const { rerender } = render(<RollingAmount amount={155_300} />);
    rerender(<RollingAmount amount={124_500} />);
    const text = screen.getByText(formatPrice(124_500), { normalizer: (value) => value });
    expect(text.nextElementSibling?.getAttribute("aria-hidden")).toBe("true");
  });

  it("turns forwards when the amount rises and backwards when it drops, past 9 and 0 too", () => {
    const { container, rerender } = render(<RollingAmount amount={198} />);
    rerender(<RollingAmount amount={201} />);
    expect(wheels(container)).toEqual([
      [1, 2],
      [9, 10],
      [8, 11],
    ]);
    settle();
    rerender(<RollingAmount amount={198} />);
    expect(wheels(container)).toEqual([
      [2, 1],
      [0, -1],
      [1, -2],
    ]);
  });

  it("goes on from where a turning digit was heading when the amount changes again", () => {
    const { container, rerender } = render(<RollingAmount amount={8} />);
    rerender(<RollingAmount amount={11} />);
    rerender(<RollingAmount amount={14} />);
    expect(wheels(container).at(-1)).toEqual([8, 14]);
  });

  it("turns only the digits that change, and shows a new one as it is", () => {
    const { container, rerender } = render(<RollingAmount amount={99_000} />);
    rerender(<RollingAmount amount={100_000} />);
    expect(wheels(container)).toEqual([
      [9, 10],
      [9, 10],
    ]);
  });
});

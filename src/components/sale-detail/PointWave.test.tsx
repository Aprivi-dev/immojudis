// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PointWave } from "@/components/sale-detail/PointWave";

let arrive: () => void;
let fillRect: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  fillRect = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    scale: vi.fn(),
    clearRect: vi.fn(),
    fillRect,
  } as unknown as RenderingContext);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 50),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        arrive = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const wave = (container: HTMLElement) => container.querySelector("canvas")!.dataset.wave;

it("garde le bloc caché jusqu'à son arrivée à l'écran, puis le découvre et s'arrête", () => {
  const onEnd = vi.fn();
  const { container } = render(<PointWave onEnd={onEnd} />);
  act(() => vi.advanceTimersByTime(5_000));
  expect(wave(container)).toBe("covering");
  expect(fillRect).not.toHaveBeenCalled();

  act(() => arrive());
  act(() => vi.advanceTimersByTime(300));
  expect(wave(container)).toBe("covering");
  expect(fillRect).toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  expect(wave(container)).toBe("uncovering");
  expect(onEnd).not.toHaveBeenCalled();
  act(() => vi.runAllTimers());
  expect(onEnd).toHaveBeenCalledOnce();
});

it("laisse le bloc visible tout de suite quand il n'y a rien à jouer", () => {
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  expect(wave(render(<PointWave onEnd={() => {}} />).container)).toBeUndefined();
});

it("laisse le bloc visible tout de suite pour qui a demandé moins d'animations", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  expect(wave(render(<PointWave onEnd={() => {}} />).container)).toBeUndefined();
});

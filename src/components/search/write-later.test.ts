// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeLater } from "./write-later";

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/sales");
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** Un clic sur un lien vers `href`, suivi par le routeur ou laissé au navigateur. */
function clickLink(href: string, routed = true) {
  const link = document.createElement("a");
  link.href = href;
  if (routed) link.addEventListener("click", (event) => event.preventDefault());
  // Clic non suivi par le routeur : jsdom ne doit pas ouvrir la page non plus.
  else window.addEventListener("click", (event) => event.preventDefault(), { once: true });
  document.body.append(link);
  link.click();
}

it.each([
  ["une autre page s'ouvre", "/sales/1", true, 0],
  ["la page suivante de la même liste", "/sales?page=2", true, 1],
  ["un nouvel onglet", "/sales/1", false, 1],
])("au clic sur un lien : %s", (_label, href, routed, writes) => {
  const write = vi.fn();
  writeLater(write, 320);
  clickLink(href, routed);
  vi.advanceTimersByTime(320);
  expect(write).toHaveBeenCalledTimes(writes);
});

it("s'annule", () => {
  const write = vi.fn();
  writeLater(write, 320)();
  vi.advanceTimersByTime(320);
  expect(write).not.toHaveBeenCalled();
});

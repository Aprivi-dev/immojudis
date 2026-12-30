// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openRowLink } from "./open-row-link";

const opened = vi.fn();
const other = vi.fn();

function renderRow() {
  render(
    <article onClick={openRowLink}>
      <a
        href="/sales/1"
        data-row-link
        onClick={(event) => {
          event.preventDefault();
          opened(event.ctrlKey);
        }}
      >
        Maison à Lyon
      </a>
      <p>J-3</p>
      <button type="button" onClick={other}>
        Ajouter aux favoris
      </button>
    </article>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("openRowLink", () => {
  it("ouvre le lien principal d'un clic sur la ligne, une seule fois, avec la touche Ctrl", () => {
    renderRow();
    fireEvent.click(screen.getByText("J-3"), { ctrlKey: true });
    expect(opened.mock.calls).toEqual([[true]]);
    fireEvent.click(screen.getByRole("link"));
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it("laisse leur clic aux boutons de la ligne", () => {
    renderRow();
    fireEvent.click(screen.getByRole("button"));
    expect(other).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
  });

  it("n'ouvre rien quand la personne vient de sélectionner du texte", () => {
    renderRow();
    vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => "J-3" } as Selection);
    fireEvent.click(screen.getByText("J-3"));
    expect(opened).not.toHaveBeenCalled();
  });
});

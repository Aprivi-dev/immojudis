import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: vi.fn() }));

// `after()` n'existe que dans une requête : le test garde les rappels et les lance à la main.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));

import { runAfterResponse } from "@/lib/after-response.server";

describe("runAfterResponse", () => {
  beforeEach(() => {
    mocks.after.mockReset();
  });

  it("hands the task to after() inside a request, without running it before the response", async () => {
    mocks.after.mockImplementation(() => undefined);
    const task = vi.fn(async () => undefined);

    runAfterResponse(task);

    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.after).toHaveBeenCalledWith(task);
    expect(task).not.toHaveBeenCalled();
  });

  it("runs the task at once, without awaiting it, when after() throws outside a request", async () => {
    mocks.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    let finish: () => void = () => undefined;
    const done = vi.fn();
    const task = vi.fn(() =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }).then(done),
    );

    expect(() => runAfterResponse(task)).not.toThrow();
    expect(task).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();

    finish();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
  });
});

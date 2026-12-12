import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import catalog from "@/data/models.json";
import type { ModelsData } from "@/lib/types";
import { Calculator } from "./Calculator";

const models = (catalog as ModelsData).models;

// Radix measures the cache slider with a browser API missing from jsdom.
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("calculator shared links", () => {
  it.each([
    ["", "$5.4000", "$2.5760"],
    ["&cache=50", "$3.1200", "$1.5424"],
    ["&batch=1", "$2.7000", "$1.2880"],
  ])("restores the selected tier from ?in=300000&out=10000%s and switches back", (options, long, short) => {
    window.history.replaceState(null, "", `/gpt-6-3-astra-cost-calculator?in=300000&out=10000${options}`);
    render(<Calculator models={models} defaultModelId="gpt-6-3-astra" />);
    const total = screen.getByText("Total cost per call").parentElement;
    expect(total).toHaveTextContent(long);
    expect(screen.getByText(/Long-context rates apply/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Input tokens"), { target: { value: "272000" } });
    expect(total).toHaveTextContent(short);
    expect(screen.queryByText(/Long-context rates apply/)).toBeNull();
  });
});

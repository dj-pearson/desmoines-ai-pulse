import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { LastUpdatedBadge } from "@/components/LastUpdatedBadge";

describe("LastUpdatedBadge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-10T18:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says when the row changed, and never that it was verified", () => {
    const { container } = render(<LastUpdatedBadge updatedAt="2026-01-08T18:00:00Z" />);
    expect(container.textContent).toBe("Last updated: 2 days ago");
  });

  it("renders nothing without a date", () => {
    const { container } = render(<LastUpdatedBadge />);
    expect(container.textContent).toBe("");
  });
});

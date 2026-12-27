import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
const from = vi.fn();
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, from: (...a: unknown[]) => from(...a) },
}));

import { DataExportSection } from "@/components/account/DataExportSection";

const EXPORT = {
  exportedAt: "2026-01-01T00:00:00Z",
  data: { profiles: [{ user_id: "u1" }], share_events: [{ id: "s1" }] },
  unavailable: [] as unknown[],
};
let saved: Blob[];

beforeEach(() => {
  saved = [];
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn((b: Blob) => {
    saved.push(b);
    return "blob:x";
  }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** jsdom's Blob has no text(). */
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
const press = (name = "Download my data") => userEvent.click(screen.getByRole("button", { name }));

describe("DataExportSection", () => {
  it("downloads what the server returned, whole, and reads no table itself", async () => {
    invoke.mockResolvedValue({ data: EXPORT, error: null });
    render(<DataExportSection />);
    await press();
    expect(invoke).toHaveBeenCalledWith("export-user-data");
    expect(from).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
    expect(JSON.parse(await readBlob(saved[0]))).toEqual(EXPORT);
    expect(screen.getByRole("status").textContent).toMatch(/has downloaded\. Keep/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a partial export names what is missing and does not call itself complete", async () => {
    invoke.mockResolvedValue({
      data: {
        ...EXPORT,
        unavailable: [
          { table: "user_event_reminders", code: "42501", message: "permission denied" },
          { table: "email_log", code: "TRUNCATED", message: "Read 1000 of 1200 rows." },
        ],
      },
      error: null,
    });
    render(<DataExportSection />);
    await press();
    expect(saved).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toMatch(/isn't complete/);
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("event reminders");
    expect(notice.textContent).toContain("email log (only some)");
    expect(notice.textContent).toContain("privacy@desmoinesinsider.com");
    expect(notice.textContent).not.toContain("permission denied");
  });

  it.each([
    ["an error", { data: null, error: new Error("boom") }],
    ["a body with no data", { data: { error: "nope" }, error: null }],
  ])("%s downloads nothing and offers another try", async (_name, answer) => {
    invoke.mockResolvedValueOnce(answer).mockResolvedValueOnce({ data: EXPORT, error: null });
    render(<DataExportSection />);
    await press();
    expect(saved).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toMatch(/nothing was downloaded/);
    await press("Try again");
    expect(saved).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

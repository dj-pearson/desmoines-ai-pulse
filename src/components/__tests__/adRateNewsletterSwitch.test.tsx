import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AdRateManager } from "@/components/admin/AdRateManager";

/** LEAP-001: putting the digest sponsor on sale used to take SQL. */
const { updates } = vi.hoisted(() => ({ updates: [] as Array<Record<string, unknown>> }));

vi.mock("@/integrations/supabase/client", () => {
  const row = (placement_type: string, base_daily_rate: number, is_active: boolean) => ({
    id: placement_type, placement_type, base_daily_rate, is_active, cpm_rate: 10, min_days: 1, max_days: 1,
    min_lead_time_days: 3, discount_7_day: 0, discount_14_day: 0, discount_30_day: 0, peak_multiplier: 1,
    high_multiplier: 1, updated_at: new Date().toISOString(),
  });
  return {
    supabase: {
      auth: { getUser: () => Promise.resolve({ data: { user: { id: "admin" } } }) },
      from: () => ({
        select: () => ({
          order: () => Promise.resolve({ data: [row("newsletter_sponsor", 0, false), row("top_banner", 10, true)], error: null }),
        }),
        update: (values: Record<string, unknown>) => ({
          eq: (_column: string, id: string) => {
            updates.push({ id, ...values });
            return Promise.resolve({ error: null });
          },
        }),
      }),
    },
  };
});

describe("AdRateManager newsletter switch", () => {
  beforeEach(() => {
    updates.length = 0;
  });

  it("puts the slot on sale, but not without a price", async () => {
    render(<AdRateManager />);
    // Only this placement is refused when inactive, so only it gets a switch.
    const toggle = await screen.findByRole("switch", { name: "On sale on /advertise" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(toggle);
    const save = screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;
    expect(screen.getByRole("alert").textContent).toContain("Set a price above $0");
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Price per issue ($)"), { target: { value: "150" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toMatchObject({ id: "newsletter_sponsor", is_active: true, base_daily_rate: 150 });
  });
});

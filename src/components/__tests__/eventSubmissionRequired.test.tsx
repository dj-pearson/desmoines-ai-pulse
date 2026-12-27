import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserSubmittedEvent } from "@/hooks/useUserSubmittedEvents";

/**
 * Category and date are marked required but neither was a form field: a
 * submission without them went through and could never be published.
 */

const h = vi.hoisted(() => ({ submit: vi.fn(), update: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock("@/hooks/useUserSubmittedEvents", () => ({
  useSubmitEvent: () => ({ mutateAsync: h.submit, isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: h.update, isPending: false }),
}));
vi.mock("@/hooks/useMediaUpload", () => ({
  useMediaUpload: () => ({ upload: vi.fn(), isUploading: false, progress: null, error: null }),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: h.success, warning: h.warning, error: vi.fn() } }));

import EventSubmissionForm from "@/components/EventSubmissionForm";
import { EVENT_CATEGORIES } from "@/lib/eventCategories";
import { SUBMISSION_REVIEW_COPY } from "@/lib/businessCopy";

const saved = (over: Partial<UserSubmittedEvent> = {}): UserSubmittedEvent =>
  ({
    id: "sub-1",
    title: "Jazz in the Park",
    description: "An evening of jazz",
    venue: "Water Works Park",
    category: EVENT_CATEGORIES[0],
    date: "2026-03-14T12:00:00.000Z",
    start_time: "19:00",
    status: "approved",
    ...over,
  }) as UserSubmittedEvent;

const save = () => userEvent.click(screen.getByRole("button", { name: /Save Changes/ }));

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockResolvedValue({ listing: "hidden" });
});

describe("required category and date", () => {
  it("without a date it sends nothing, says so and goes to the date button", async () => {
    render(<EventSubmissionForm editEvent={saved({ date: undefined })} />);
    await save();

    const date = screen.getByRole("button", { name: /^Event Date \*/ });
    await waitFor(() => expect(date).toHaveFocus());
    expect(date).toHaveAttribute("aria-invalid", "true");
    expect(date).toHaveAccessibleDescription("Pick a date");
    expect(screen.getByRole("button", { name: /Go to Date field/ })).toBeInTheDocument();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("without a category it sends nothing, says so and goes to the select", async () => {
    render(<EventSubmissionForm editEvent={saved({ category: undefined, venue: "" })} />);
    await save();

    const category = screen.getByLabelText("Category *");
    await waitFor(() => expect(category).toHaveFocus());
    expect(category).toHaveAttribute("aria-invalid", "true");
    expect(category).toHaveAccessibleDescription("Choose a category");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("asks again for a category the list no longer has", async () => {
    render(<EventSubmissionForm editEvent={saved({ category: "Art & Culture (old)" })} />);
    await save();
    expect(await screen.findAllByText("Choose a category")).not.toHaveLength(0);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("an empty form points at the first field, not the summary", async () => {
    render(<EventSubmissionForm />);
    await userEvent.click(screen.getByRole("button", { name: /Submit Event/ }));
    await waitFor(() => expect(screen.getByLabelText("Event Title *")).toHaveFocus());
    expect(screen.getAllByText("Choose a category")).not.toHaveLength(0);
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("a complete edit is saved with its day, and says the event is off the site", async () => {
    render(<EventSubmissionForm editEvent={saved()} />);
    await save();
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update.mock.calls[0][0]).toMatchObject({
      id: "sub-1",
      status: "pending",
      category: EVENT_CATEGORIES[0],
      date: "2026-03-14T12:00:00.000Z",
    });
    expect(h.success).toHaveBeenCalledWith("Saved. Your event is off the site while we check the changes.");
  });

  it("does not say it is off the site when it was not live, or could not be taken down", async () => {
    h.update.mockResolvedValue({ listing: "not_live" });
    const first = render(<EventSubmissionForm editEvent={saved()} />);
    await save();
    await waitFor(() => expect(h.success).toHaveBeenCalledTimes(1));
    expect(h.success.mock.calls[0][0]).not.toMatch(/off the site/);
    expect(h.warning).not.toHaveBeenCalled();
    first.unmount();

    h.update.mockResolvedValue({ listing: "failed" });
    render(<EventSubmissionForm editEvent={saved()} />);
    await save();
    await waitFor(() => expect(h.warning).toHaveBeenCalledTimes(1));
    expect(h.warning.mock.calls[0][0]).toMatch(/couldn't take the old version off the site/);
    expect(h.success).toHaveBeenCalledTimes(1);
  });

  it("a complete new submission goes through once a day is picked", async () => {
    render(<EventSubmissionForm copyFrom={saved({ date: undefined, status: "rejected" })} />);
    const date = screen.getByRole("button", { name: /^Event Date \*/ });
    await userEvent.click(date);
    // Next month, where every day can be picked whatever today is.
    await userEvent.click(screen.getByRole("button", { name: /next month/i }));
    await userEvent.click(screen.getByRole("gridcell", { name: "15" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /Submit Event/ }));
    await waitFor(() => expect(h.submit).toHaveBeenCalledTimes(1));
    expect(h.submit.mock.calls[0][0].date).toMatch(/^\d{4}-\d{2}-15T12:00:00\.000Z$/);
  });

  it("states the same review time as the page around it, and never 48 hours", () => {
    render(<EventSubmissionForm />);
    expect(screen.getByText(new RegExp(SUBMISSION_REVIEW_COPY))).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/48 hours/);
  });
});

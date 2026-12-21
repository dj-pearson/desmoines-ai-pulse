import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SharePrompt, SHARE_PROMPT_TEXT } from "@/components/SharePrompt";
import { storage } from "@/lib/safeStorage";
import {
  SHARE_PROMPT_STORAGE_KEY,
  readSharePromptState,
  requestSharePrompt,
  resetSharePromptBusForTests,
  sharePromptKey,
} from "@/lib/sharePrompt";

const share = { title: "Jazz Night", description: "Live jazz", url: "https://example.com/events/jazz" };

beforeEach(() => {
  storage.remove(SHARE_PROMPT_STORAGE_KEY);
  resetSharePromptBusForTests();
});

describe("SharePrompt", () => {
  it("renders nothing until its item is requested, inside a polite live region", () => {
    render(<SharePrompt itemKey="event:1" share={share} />);
    const region = screen.getByTestId("share-prompt-region");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();

    act(() => requestSharePrompt("event:other"));
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();

    act(() => requestSharePrompt("event:1"));
    const send = screen.getByRole("button", { name: SHARE_PROMPT_TEXT });
    expect(region.contains(send)).toBe(true);
    // Not a modal: no dialog until the person chooses to send.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(send.getAttribute("aria-haspopup")).toBe("dialog");
    expect(readSharePromptState().shown["event:1"]).toBeTypeOf("number");
  });

  it("does not show the same item again after a remount", () => {
    const first = render(<SharePrompt itemKey="event:1" share={share} />);
    act(() => requestSharePrompt("event:1"));
    expect(screen.getByRole("button", { name: SHARE_PROMPT_TEXT })).toBeTruthy();
    first.unmount();

    render(<SharePrompt itemKey="event:1" share={share} />);
    act(() => requestSharePrompt("event:1"));
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();
  });

  it("hides on Not now and remembers the dismissal", () => {
    render(<SharePrompt itemKey="event:2" share={share} />);
    act(() => requestSharePrompt("event:2"));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();
    expect(readSharePromptState().dismissed).toContain("event:2");
  });

  it("claims a request made just before it mounted, and calls onSend", () => {
    const onSend = vi.fn();
    requestSharePrompt("trip:9");
    render(<SharePrompt itemKey="trip:9" onSend={onSend} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE_PROMPT_TEXT }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("claims the request when the new key mounts after it (key change on an already mounted prompt)", () => {
    const { rerender } = render(<SharePrompt itemKey="trip:old" onSend={() => {}} />);
    requestSharePrompt("trip:new");
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();
    rerender(<SharePrompt itemKey="trip:new" onSend={() => {}} />);
    expect(screen.getByRole("button", { name: SHARE_PROMPT_TEXT })).toBeTruthy();
  });

  it("hides an offer shown for the previous key when the key changes", () => {
    const { rerender } = render(<SharePrompt itemKey="trip:a" onSend={() => {}} />);
    act(() => requestSharePrompt("trip:a"));
    // Counter-assertion: the offer was showing for the first key.
    expect(screen.getByRole("button", { name: SHARE_PROMPT_TEXT })).toBeTruthy();

    rerender(<SharePrompt itemKey="trip:b" onSend={() => {}} />);
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();

    // The new key still shows when it is requested.
    act(() => requestSharePrompt("trip:b"));
    expect(screen.getByRole("button", { name: SHARE_PROMPT_TEXT })).toBeTruthy();
  });
});

/**
 * The trip planner's order of events: the mutation's onSuccess sets the
 * selected trip, the awaited generate resolves, the page requests the prompt,
 * then switches to the itinerary tab. Radix Tabs unmounts inactive content, so
 * the prompt mounts after the request (pending path); if the itinerary tab
 * were already open, it would be mounted first (subscriber path). Both must
 * show the prompt exactly once.
 */
interface Trip {
  id: string;
}

function PlannerHarness({ generate, startTab }: { generate: () => Promise<Trip>; startTab: string }) {
  const [tab, setTab] = useState(startTab);
  const [selected, setSelected] = useState<Trip | null>(startTab === "itinerary" ? { id: "old" } : null);
  const onGenerate = async () => {
    const trip = await generate().then((t) => {
      setSelected(t); // onSuccess, before mutateAsync resolves
      return t;
    });
    requestSharePrompt(sharePromptKey("trip", trip.id));
    setTab("itinerary");
  };
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList>
        <TabsTrigger value="plan">Plan</TabsTrigger>
        <TabsTrigger value="itinerary">Itinerary</TabsTrigger>
      </TabsList>
      <TabsContent value="plan">
        <button type="button" onClick={() => void onGenerate()}>
          Generate
        </button>
      </TabsContent>
      <TabsContent value="itinerary">
        {selected && <SharePrompt itemKey={sharePromptKey("trip", selected.id)} onSend={() => {}} />}
        {startTab === "itinerary" && (
          <button type="button" onClick={() => void onGenerate()}>
            Regenerate
          </button>
        )}
      </TabsContent>
    </Tabs>
  );
}

describe("SharePrompt in the trip planner flow", () => {
  it("shows once after generating from the plan tab (prompt mounts after the request)", async () => {
    render(<PlannerHarness startTab="plan" generate={() => Promise.resolve({ id: "t1" })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    });
    expect(screen.getAllByRole("button", { name: SHARE_PROMPT_TEXT })).toHaveLength(1);
    expect(readSharePromptState().shown["trip:t1"]).toBeTypeOf("number");
  });

  it("shows once when the itinerary is already mounted when the new trip arrives", async () => {
    render(<PlannerHarness startTab="itinerary" generate={() => Promise.resolve({ id: "t2" })} />);
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    });
    expect(screen.getAllByRole("button", { name: SHARE_PROMPT_TEXT })).toHaveLength(1);
    expect(Object.keys(readSharePromptState().shown)).toEqual(["trip:t2"]);
  });
});

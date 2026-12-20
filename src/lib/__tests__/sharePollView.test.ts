import { describe, expect, it } from "vitest";
import {
  sharePollNamesLine,
  sharePollPath,
  sharePollSignupHref,
  sharePollTitle,
  sharePollTotal,
  sharePollUrl,
  sharePollVoteState,
  showSharePollSignup,
} from "@/lib/sharePollView";

/** WEB-SHARE-006: the pure half of /in/:code. */
describe("sharePollVoteState", () => {
  it("is new when this browser has not voted", () => {
    expect(sharePollVoteState({ isExpired: false, myChoice: null })).toBe("new");
  });

  it("is voted for each choice on record, so a repeat visit shows it", () => {
    for (const choice of ["in", "maybe", "out"] as const) {
      expect(sharePollVoteState({ isExpired: false, myChoice: choice })).toBe("voted");
    }
  });

  it("is closed once the poll expires, voted or not", () => {
    expect(sharePollVoteState({ isExpired: true, myChoice: null })).toBe("closed");
    expect(sharePollVoteState({ isExpired: true, myChoice: "in" })).toBe("closed");
  });
});

describe("showSharePollSignup", () => {
  it("shows only after a signed-out visitor has voted", () => {
    expect(showSharePollSignup({ myChoice: "in" }, false)).toBe(true);
    expect(showSharePollSignup({ myChoice: "out" }, false)).toBe(true);
  });

  it("never before the vote", () => {
    expect(showSharePollSignup({ myChoice: null }, false)).toBe(false);
  });

  it("never to someone already signed in", () => {
    expect(showSharePollSignup({ myChoice: "in" }, true)).toBe(false);
  });
});

describe("links and titles", () => {
  it("builds /in/:code on the given origin", () => {
    expect(sharePollPath("ab12cd34ef56")).toBe("/in/ab12cd34ef56");
    expect(sharePollUrl("ab12cd34ef56", "https://desmoinesinsider.com/")).toBe(
      "https://desmoinesinsider.com/in/ab12cd34ef56",
    );
  });

  it("titles the poll Who's in for <title>?", () => {
    expect(sharePollTitle("Jazz in July")).toBe("Who's in for Jazz in July?");
    expect(sharePollTitle("  ")).toBe("Who's in?");
    expect(sharePollTitle(null)).toBe("Who's in?");
  });

  it("sends sign-up back to the poll", () => {
    expect(sharePollSignupHref("ab12cd34ef56")).toBe("/auth?mode=signup&redirect=%2Fin%2Fab12cd34ef56");
  });
});

describe("tally text", () => {
  it("totals the three choices", () => {
    expect(sharePollTotal({ counts: { in: 3, maybe: 1, out: 2 } })).toBe(6);
  });

  it("lists names, and says how many more when the server capped the list", () => {
    expect(sharePollNamesLine(["Sam", "Ana"], 2)).toBe("Sam, Ana");
    expect(sharePollNamesLine(["Sam", "Ana"], 52)).toBe("Sam, Ana and 50 more");
    expect(sharePollNamesLine([], 0)).toBe("");
  });
});

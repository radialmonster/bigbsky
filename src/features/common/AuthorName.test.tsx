import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getVideoEmbed } from "../../api";
import { AuthorName } from "./AuthorName";

const base = { did: "did:plc:a", handle: "a.example", displayName: "Ada" };

describe("AuthorName", () => {
  it("marks verified accounts and trusted verifiers", () => {
    const { unmount } = render(<AuthorName profile={{ ...base, verification: { verifiedStatus: "valid" } }} />);
    expect(screen.getByRole("img", { name: "Verified account" })).toBeTruthy();
    unmount();
    render(<AuthorName profile={{ ...base, verification: { trustedVerifierStatus: "valid" } }} />);
    expect(screen.getByRole("img", { name: "Trusted verifier" })).toBeTruthy();
  });

  it("shows no mark for unverified or invalid accounts", () => {
    render(<AuthorName profile={{ ...base, verification: { verifiedStatus: "invalid" } }} />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("getVideoEmbed", () => {
  it("flags GIF presentation", () => {
    expect(getVideoEmbed({ playlist: "https://v.example/p.m3u8", presentation: "gif" })?.isGif).toBe(true);
    expect(getVideoEmbed({ playlist: "https://v.example/p.m3u8" })?.isGif).toBe(false);
  });
});

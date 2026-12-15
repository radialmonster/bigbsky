import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RichTextFacet } from "../../api";
import { renderRichText } from "./RichText";

function linkFacet(byteStart: number, byteEnd: number, uri: string): RichTextFacet {
  return { index: { byteStart, byteEnd }, features: [{ $type: "app.bsky.richtext.facet#link", uri }] };
}

function mentionFacet(byteStart: number, byteEnd: number, did: string): RichTextFacet {
  return { index: { byteStart, byteEnd }, features: [{ $type: "app.bsky.richtext.facet#mention", did }] };
}

function tagFacet(byteStart: number, byteEnd: number, tag: string): RichTextFacet {
  return { index: { byteStart, byteEnd }, features: [{ $type: "app.bsky.richtext.facet#tag", tag }] };
}

describe("renderRichText", () => {
  it("passes plain text through without wrapping", () => {
    expect(renderRichText("", undefined)).toBe("");
    expect(renderRichText("just words", undefined)).toBe("just words");
  });

  it("renders a link facet as an external anchor and stops propagation on click", () => {
    const text = "see https://example.com now";
    const container = document.createElement("div");
    const { container: rendered } = render(
      renderRichText(text, [linkFacet(4, 23, "https://example.com")]),
      { container },
    );
    const link = rendered.querySelector("a.post-link") as HTMLAnchorElement;
    expect(link).toBeTruthy();
    expect(link.textContent).toBe("https://example.com");
    expect(link.href).toBe("https://example.com/");
    expect(link.target).toBe("_blank");
  });

  it.each([
    ["bsky.app/profile/did:...", "https://bsky.app/profile/did:plc:ma4dxq7gognvcmxdiduybkvm/post/3n4nhleqhzc2g"],
    ["example.org/a…", "https://example.org/article?q=hello#section"],
    ["example.org/news", "https://example.org/news"],
  ])("expands %s without rewriting the destination", (text, uri) => {
    render(renderRichText(text, [linkFacet(0, new TextEncoder().encode(text).length, uri)]));
    const link = screen.getByRole("link", { name: uri }) as HTMLAnchorElement;
    expect(link.href).toBe(uri);
    expect(link.target).toBe("_blank");
  });

  it("keeps an author's custom label", () => {
    render(renderRichText("Read more...", [linkFacet(0, 12, "https://example.org/article")]));
    expect(screen.getByRole("link").textContent).toBe("Read more...");
  });

  it("renders a mention facet as a button that opens the profile", () => {
    const text = "@alice.test";
    const onOpenProfile = vi.fn();
    render(renderRichText(text, [mentionFacet(0, 11, "did:plc:alice")], onOpenProfile));
    const button = screen.getByRole("button", { name: "@alice.test" });
    fireEvent.click(button);
    expect(onOpenProfile).toHaveBeenCalledWith({ did: "did:plc:alice", handle: "alice.test" });
  });

  it("renders a tag facet as a button that opens an in-app tag search", () => {
    const text = "#BlueSky";
    const onOpenTag = vi.fn();
    render(renderRichText(text, [tagFacet(0, 8, "BlueSky")], undefined, onOpenTag));
    const button = screen.getByRole("button", { name: "#BlueSky" });
    fireEvent.click(button);
    expect(onOpenTag).toHaveBeenCalledWith("BlueSky");
  });

  it("drops link facets whose uri is not a safe http(s) URL back to plain text", () => {
    const text = "bad javascript:alert(1) link";
    render(renderRichText(text, [linkFacet(4, 20, "javascript:alert(1)")]));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("bad javascript:alert(1) link")).toBeTruthy();
  });
});

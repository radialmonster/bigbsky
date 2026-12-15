import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicVideos } from "../../api";
import { loadReaderPage, resolvePackCode } from "./readerPages";

vi.mock("../../auth", () => ({
  getViewerPeople: vi.fn(),
  searchPostsAuthed: async (...args: Parameters<typeof import("../../api").searchPosts>) =>
    (await import("../../api")).searchPosts(...args),
}));

afterEach(() => vi.unstubAllGlobals());

describe("reader page data", () => {
  it("looks up a short pack with the Bluesky JSON resolver and follows the pack record", async () => {
    const pack = { uri: "at://did:plc:abc/app.bsky.graph.starterpack/Key", record: { name: "Science" } };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ url: "https://bsky.app/start/did:plc:abc/Key?ref=share" }))
      .mockResolvedValueOnce(Response.json({ starterPack: pack }));
    vi.stubGlobal("fetch", fetch);
    const result = await loadReaderPage({ kind: "short-pack", code: "short" }, "", "top");
    expect(result.items).toEqual([pack]);
    expect(fetch.mock.calls[0][0]).toBe("https://go.bsky.app/short");
    expect(fetch.mock.calls[1][0].searchParams.get("starterPack")).toBe(pack.uri);
  });

  it("rejects a short link pointing off-site", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ url: "https://example.com/start/alice.test/key" })));
    await expect(resolvePackCode("x")).rejects.toThrow("starter pack");
  });

  it("keeps the cursor and maps likes to actors", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ likes: [{ actor: { did: "did:plc:a" } }], cursor: "next" }));
    vi.stubGlobal("fetch", fetch);
    const result = await loadReaderPage({ kind: "feed-likes", actor: "did:plc:b", key: "feed" }, "", "top", "page");
    expect(result).toEqual({ items: [{ did: "did:plc:a" }], cursor: "next" });
    expect(fetch.mock.calls[0][0].searchParams.get("uri")).toBe("at://did:plc:b/app.bsky.feed.generator/feed");
    expect(fetch.mock.calls[0][0].searchParams.get("cursor")).toBe("page");
  });

  it("uses structured hashtag, author and video filters", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ posts: [] }));
    vi.stubGlobal("fetch", fetch);
    await loadReaderPage({ kind: "hashtag", term: "sky" }, "sky", "latest");
    await loadReaderPage({ kind: "author-search", actor: "a.test", term: "art" }, "art", "top");
    await getPublicVideos();
    const params = fetch.mock.calls.map(([url]) => url.searchParams);
    expect(params[0].get("hashtags")).toBe("sky");
    expect(params[0].get("sort")).toBe("recent");
    expect(params[1].get("authors")).toBe("a.test");
    expect(params[1].get("query")).toBe("art");
    expect(params[2].get("hasVideo")).toBe("true");
  });
});

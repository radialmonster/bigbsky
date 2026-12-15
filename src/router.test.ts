// Behavioral tests for getRouteState — the URL → RouteState parser. These
// exercise the real shipped helper against the path shapes BigBsky routes plus
// the robustness cases from the code review: trailing/duplicate slashes and
// non-lowercase keyword segments.

import { afterEach, describe, expect, it, vi } from "vitest";
import { getRouteState } from "./router";

// getRouteState reads window.location.search for the search query. Drive it via
// history.replaceState, which actually updates window.location under jsdom.
function withSearch(search: string, run: () => void) {
  const original = window.location.pathname + window.location.search;
  window.history.replaceState({}, "", `/search${search}`);
  try {
    run();
  } finally {
    window.history.replaceState({}, "", original);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getRouteState", () => {
  it("parses a post route, preserving actor and rkey case", () => {
    expect(getRouteState("/profile/Alice.bsky.social/post/AbC123")).toEqual({
      kind: "post",
      actor: "Alice.bsky.social",
      rkey: "AbC123",
    });
  });

  it("opens a domain-swapped post with either raw or encoded DID", () => {
    const actor = "did:plc:ma4dxq7gognvcmxdiduybkvm";
    for (const name of [actor, encodeURIComponent(actor)]) {
      expect(getRouteState(`/profile/${name}/post/3n4nhleqhzc2g`)).toEqual({
        kind: "post", actor, rkey: "3n4nhleqhzc2g",
      });
    }
  });

  it.each([["feed", "app.bsky.feed.generator"], ["lists", "app.bsky.graph.list"]])(
    "routes /profile/:actor/%s/:rkey to a reader instead of the actor profile",
    (path, collection) => {
      expect(getRouteState(`/profile/did:plc:abc/${path}/Key`)).toEqual({
        kind: "feed", uri: `at://did:plc:abc/${collection}/Key`,
      });
      expect(getRouteState(`/profile/alice.example/${path}/Key`)).toEqual({
        kind: "surface", name: "resolving", feedLink: { actor: "alice.example", collection, rkey: "Key" },
      });
    },
  );

  it("maps bookmarks and searches to their equivalent reader surfaces", () => {
    expect(getRouteState("/saved")).toEqual({ kind: "surface", name: "bookmarks" });
    expect(getRouteState("/hashtag/caf%C3%A9")).toMatchObject({ reader: { kind: "hashtag", term: "café" } });
    expect(getRouteState("/topic/books")).toMatchObject({ reader: { kind: "topic", term: "books" } });
    withSearch("?q=hi", () => {
      expect(getRouteState("/profile/a.test/search")).toMatchObject({ reader: { kind: "author-search", actor: "a.test", term: "hi" } });
    });
  });

  it.each([
    ["/profile/a.test/post/1/liked-by", "liked-by"], ["/profile/a.test/post/1/reposted-by", "reposted-by"],
    ["/profile/a.test/post/1/quotes", "quotes"], ["/profile/a.test/feed/1/liked-by", "feed-likes"],
    ["/profile/a.test/labeler/liked-by", "labeler-likes"], ["/profile/a.test/follows", "follows"],
    ["/profile/a.test/followers", "followers"], ["/profile/a.test/known-followers", "known-followers"],
    ["/starter-pack/a.test/abc", "pack"], ["/starter-pack-short/abc", "short-pack"],
    ["/start/a.test/abc", "pack"], ["/notifications/activity", "activity"],
  ])("opens %s as a native reader", (path, kind) => {
    expect(getRouteState(path)).toMatchObject({ kind: "surface", reader: { kind } });
  });

  it("retains the video feed, notification settings and message destinations", () => {
    expect(getRouteState("/video-feed")).toMatchObject({ kind: "feed", uri: expect.stringContaining("/thevids") });
    expect(getRouteState("/settings/notifications")).toEqual({ kind: "surface", name: "settings" });
    expect(getRouteState("/messages/thread")).toEqual({ kind: "surface", name: "chat" });
  });

  it("does not silently substitute a parent page for unsupported subpages", () => {
    for (const path of ["/profile/a.test/post/1/edit-history", "/starter-pack/edit/abc", "/settings/app-passwords"]) {
      expect(getRouteState(path)).toEqual({ kind: "surface", name: "bluesky" });
    }
  });

  it("parses a profile route", () => {
    expect(getRouteState("/profile/bob.bsky.social")).toEqual({ kind: "profile", actor: "bob.bsky.social" });
  });

  it("maps bare /profile to the self-profile surface", () => {
    expect(getRouteState("/profile")).toEqual({ kind: "surface", name: "profile" });
  });

  it("parses a feed route, preserving the feed uri case", () => {
    const uri = "at://did:plc:Xyz/app.bsky.feed.generator/Whats-Hot";
    expect(getRouteState(`/feed/${encodeURIComponent(uri)}`)).toEqual({ kind: "feed", uri });
  });

  it("parses a search route with the q param", () => {
    withSearch("?q=hello%20world", () => {
      expect(getRouteState("/search")).toEqual({ kind: "search", query: "hello world" });
    });
  });

  it("parses a search route with no q param", () => {
    withSearch("", () => {
      expect(getRouteState("/search")).toEqual({ kind: "search", query: undefined });
    });
  });

  it("parses the oauth callback surface", () => {
    expect(getRouteState("/oauth/callback")).toEqual({ kind: "surface", name: "oauth-callback" });
  });

  it("parses each standalone surface", () => {
    for (const name of ["explore", "feeds", "notifications", "chat", "lists", "bookmarks", "settings", "info"]) {
      expect(getRouteState(`/${name}`)).toEqual({ kind: "surface", name });
    }
  });

  it("falls back to the default feed route for the home path and unknown paths", () => {
    expect(getRouteState("/")).toEqual({ kind: "feed" });
    expect(getRouteState("/totally-unknown")).toEqual({ kind: "feed" });
  });

  // Robustness cases from the code review.
  it("treats trailing and duplicate slashes the same as the clean path", () => {
    expect(getRouteState("/feeds/")).toEqual({ kind: "surface", name: "feeds" });
    expect(getRouteState("//feeds")).toEqual({ kind: "surface", name: "feeds" });
    expect(getRouteState("/profile/bob.bsky.social/")).toEqual({ kind: "profile", actor: "bob.bsky.social" });
  });

  it("matches route keywords case-insensitively but normalizes the surface name to lowercase", () => {
    expect(getRouteState("/Settings")).toEqual({ kind: "surface", name: "settings" });
    expect(getRouteState("/FEEDS")).toEqual({ kind: "surface", name: "feeds" });
    expect(getRouteState("/Profile/bob.bsky.social")).toEqual({ kind: "profile", actor: "bob.bsky.social" });
    expect(getRouteState("/Profile/Alice.bsky.social/POST/AbC123")).toEqual({
      kind: "post",
      actor: "Alice.bsky.social",
      rkey: "AbC123",
    });
    expect(getRouteState("/OAuth/Callback")).toEqual({ kind: "surface", name: "oauth-callback" });
  });

  it("returns the default feed route for an undecodable path instead of throwing", () => {
    expect(getRouteState("/%E0%A4%A")).toEqual({ kind: "feed" });
  });
});

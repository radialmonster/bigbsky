import { describe, expect, it } from "vitest";
import redirects from "../public/_redirects?raw";
import { getRouteState } from "./router";

const sources = redirects.split(/\r?\n/).filter((line) => line.startsWith("/")).map((line) => line.split(" ")[0]);
const served = (path: string) =>
  path === "/" || sources.some((source) => (source.endsWith("/*") ? path.startsWith(source.slice(0, -1)) : path === source));

describe("_redirects", () => {
  it("serves the app on every route the router knows", () => {
    for (const path of ["/", "/profile/a.example", "/profile/a.example/post/1", "/feed/x", "/search", "/oauth/callback", "/settings", "/info", "/explore", "/feeds", "/notifications", "/lists", "/bookmarks", "/chat"]) {
      expect(getRouteState(path)).toBeTruthy();
      expect(served(path), path).toBe(true);
    }
  });

  it("serves domain-swapped links directly on refresh", () => {
    for (const path of [
      "/saved", "/hashtag/books", "/topic/books", "/messages", "/messages/abc",
      "/profile/a.test/feed/abc", "/profile/a.test/lists/abc", "/profile/did:plc:abc/post/123",
      "/moderation", "/support/privacy", "/starter-pack/a.test/abc", "/video-feed",
    ]) {
      expect(served(path), path).toBe(true);
    }
  });

  it("never answers a missing asset with the app page", () => {
    expect(served("/assets/index-old.js")).toBe(false);
  });
});

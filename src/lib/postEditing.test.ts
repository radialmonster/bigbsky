import { describe, expect, it } from "vitest";
import type { FeedPost } from "../api";
import { canEditPost, EDIT_WINDOW_MS, POST_EDITING_ENABLED } from "./postEditing";

const now = Date.parse("2026-12-14T12:00:00Z");
const post: FeedPost = {
  uri: "at://did:plc:a/app.bsky.feed.post/1",
  cid: "c",
  author: { did: "did:plc:a", handle: "a.example" },
  record: { text: "x", createdAt: new Date(now - 60_000).toISOString() },
};

describe("canEditPost", () => {
  it("allows one edit of your own recent post", () => {
    expect(canEditPost(post, "did:plc:a", now)).toBe(true);
    expect(canEditPost(post, "did:plc:b", now)).toBe(false);
    expect(canEditPost(post, undefined, now)).toBe(false);
    expect(canEditPost({ ...post, editedAt: "2026-12-14T11:59:30Z" }, "did:plc:a", now)).toBe(false);
    expect(canEditPost(post, "did:plc:a", now + EDIT_WINDOW_MS)).toBe(false);
  });

  it("stays switched off until Bluesky enables editing", () => {
    expect(POST_EDITING_ENABLED).toBe(false);
  });
});

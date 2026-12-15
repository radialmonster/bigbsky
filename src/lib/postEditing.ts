import type { FeedPost } from "../api";

// Off until Bluesky turns post editing on. Before then the AppView ignores
// edits, leaving the saved record and what everyone sees out of step.
export const POST_EDITING_ENABLED: boolean = false;

export const EDIT_WINDOW_MS = 5 * 60 * 1000;
export const EDIT_MIN_ACCOUNT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Bluesky accepts one edit, shortly after posting, on your own post.
export function canEditPost(post: FeedPost, currentDid: string | undefined, now = Date.now()) {
  if (!currentDid || post.author.did !== currentDid || post.editedAt) {
    return false;
  }
  const created = Date.parse(post.record.createdAt ?? "");
  return Number.isFinite(created) && now - created < EDIT_WINDOW_MS;
}

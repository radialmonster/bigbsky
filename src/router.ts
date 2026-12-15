export type ReaderPage =
  | { kind: "followers" | "follows" | "known-followers" | "labeler-likes" | "packs"; actor: string }
  | { kind: "liked-by" | "reposted-by" | "quotes" | "feed-likes" | "pack"; actor: string; key: string }
  | { kind: "short-pack"; code: string }
  | { kind: "activity" }
  | { kind: "topic" | "hashtag"; term: string }
  | { kind: "author-search"; actor: string; term: string };

export const readerTitles: Record<ReaderPage["kind"], string> = {
  followers: "Followers", follows: "Following", "known-followers": "Followers you know",
  "liked-by": "Liked by", "reposted-by": "Reposted by", quotes: "Quotes", "feed-likes": "Feed likes",
  "labeler-likes": "Labeler likes", pack: "Starter pack", "short-pack": "Starter pack", packs: "Starter packs",
  activity: "Activity subscriptions", topic: "Topic", hashtag: "Hashtag", "author-search": "Search profile",
};

export const videoFeedUri = "at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/thevids";

export type RouteState =
  | { kind: "feed"; uri?: string }
  | { kind: "profile"; actor: string }
  | { kind: "post"; actor: string; rkey: string }
  | { kind: "search"; query?: string }
  | { kind: "surface"; name: string; reader?: ReaderPage; feedLink?: { actor: string; collection: string; rkey: string } };

// Standalone navigation surfaces (no actor/rkey/uri params). Hoisted to module
// scope so it isn't re-allocated on every getRouteState call.
const SURFACES = new Set(["explore", "feeds", "notifications", "chat", "lists", "bookmarks", "settings", "info"]);

// Recognized official paths without a native reader surface. Preserve their
// destination instead of silently displaying Home or the wrong profile.
const BLUESKY_ONLY = new Set([
  "moderation", "support", "invite", "start", "starter-pack", "starter-pack-short",
  "find-contacts", "video-feed", "sys",
]);

export function getRouteState(pathname = window.location.pathname): RouteState {
  let parts: string[];
  try {
    // filter(Boolean) drops empty segments, so leading/trailing/duplicate
    // slashes (e.g. "/feeds/", "//feeds") collapse to the same route.
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { kind: "feed" };
  }

  // Route *keywords* (profile/feed/post/search/oauth/callback/surface names) are
  // matched case-insensitively so "/Settings" or "/Profile/foo" resolve. Actor
  // handles, rkeys, and the search query keep their original case — handles are
  // normalized elsewhere and rkeys are case-sensitive.
  const seg0 = parts[0]?.toLowerCase();
  const seg2 = parts[2]?.toLowerCase();

  const external: RouteState = { kind: "surface", name: "bluesky" };
  const reader = (page: ReaderPage): RouteState => ({ kind: "surface", name: readerTitles[page.kind], reader: page });
  const [, actor, , key, sub] = parts;
  const safeKey = (value: string) => /^[a-zA-Z0-9._~:-]+$/.test(value);
  if (seg0 === "video-feed") return { kind: "feed", uri: videoFeedUri };
  if ((seg0 === "notifications" && actor === "activity") ||
      (seg0 === "settings" && actor === "notifications" && seg2 === "activity")) return reader({ kind: "activity" });
  if (seg0 === "notifications" && actor === "settings") return { kind: "surface", name: "settings" };
  if (seg0 === "settings" && actor === "saved-feeds") return { kind: "surface", name: "feeds" };
  if (seg0 === "settings" && actor === "about") return { kind: "surface", name: "info" };
  if (seg0 === "settings" && ["appearance", "following-feed", "language", "content-and-media", "account", "notifications"].includes(actor)) {
    return { kind: "surface", name: "settings" };
  }
  if (seg0 === "starter-pack-short" && actor && safeKey(actor)) return reader({ kind: "short-pack", code: actor });
  if ((seg0 === "start" || seg0 === "starter-pack") && parts.length === 3 && actor !== "edit" && safeKey(parts[2])) {
    return reader({ kind: "pack", actor, key: parts[2] });
  }
  if (seg0 === "profile" && actor) {
    if (seg2 === "followers" || seg2 === "follows" || seg2 === "known-followers") return reader({ kind: seg2, actor });
    if (seg2 === "starter-packs") return reader({ kind: "packs", actor });
    if (seg2 === "labeler" && key === "liked-by") return reader({ kind: "labeler-likes", actor });
    if (seg2 === "post" && key && safeKey(key) && (sub === "liked-by" || sub === "reposted-by" || sub === "quotes")) {
      return reader({ kind: sub, actor, key });
    }
    if (seg2 === "feed" && key && safeKey(key) && sub === "liked-by") return reader({ kind: "feed-likes", actor, key });
  }
  if (BLUESKY_ONLY.has(seg0)) return external;
  if (seg0 === "saved") return { kind: "surface", name: "bookmarks" };
  if (seg0 === "messages") return { kind: "surface", name: "chat" };
  if ((seg0 === "topic" || seg0 === "hashtag") && actor) return reader({ kind: seg0, term: actor });
  if (seg0 === "profile" && parts[1] && seg2 === "search") {
    const query = new URLSearchParams(window.location.search).get("q") || "";
    return reader({ kind: "author-search", actor, term: query });
  }

  if (seg0 === "profile" && parts[1] && (seg2 === "feed" || seg2 === "lists") && parts.length === 4) {
    const [, actor, , rkey] = parts;
    if (/[/?#\s]/.test(actor) || !/^[a-zA-Z0-9._~:-]+$/.test(rkey)) return external;
    const collection = seg2 === "feed" ? "app.bsky.feed.generator" : "app.bsky.graph.list";
    if (actor.startsWith("did:")) return { kind: "feed", uri: `at://${actor}/${collection}/${rkey}` };
    return { kind: "surface", name: "resolving", feedLink: { actor, collection, rkey } };
  }

  if (seg0 === "profile" && parts[1] && seg2 === "post" && parts[3]) {
    if (parts.length > 4) return external;
    return { kind: "post", actor: parts[1], rkey: parts[3] };
  }

  if (seg0 === "profile" && !parts[1]) {
    return { kind: "surface", name: "profile" };
  }

  if (seg0 === "profile" && parts[1]) {
    if (seg2 && seg2 !== "rss") return external;
    return { kind: "profile", actor: parts[1] };
  }

  if (seg0 === "feed" && parts[1]) {
    return { kind: "feed", uri: parts[1] };
  }

  if (seg0 === "search") {
    return { kind: "search", query: new URLSearchParams(window.location.search).get("q") || undefined };
  }

  if (seg0 === "oauth" && parts[1]?.toLowerCase() === "callback") {
    return { kind: "surface", name: "oauth-callback" };
  }

  if ((seg0 === "settings" || seg0 === "notifications") && parts[1]) return external;
  if (seg0 && SURFACES.has(seg0)) {
    return { kind: "surface", name: seg0 };
  }

  return { kind: "feed" };
}

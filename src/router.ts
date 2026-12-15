export type RouteState =
  | { kind: "feed"; uri?: string }
  | { kind: "profile"; actor: string }
  | { kind: "post"; actor: string; rkey: string }
  | { kind: "search"; query?: string }
  | { kind: "surface"; name: string; feedLink?: { actor: string; collection: string; rkey: string } };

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
  if (BLUESKY_ONLY.has(seg0)) return external;
  if (seg0 === "saved") return { kind: "surface", name: "bookmarks" };
  if (seg0 === "messages") return parts[1] ? external : { kind: "surface", name: "chat" };
  if (seg0 === "hashtag" && parts[1]) return { kind: "search", query: "#" + parts[1].replace(/^#/, "") };
  if (seg0 === "topic" && parts[1]) return { kind: "search", query: parts[1] };
  if (seg0 === "profile" && parts[1] && seg2 === "search") {
    const query = new URLSearchParams(window.location.search).get("q") || "";
    return { kind: "search", query: `from:${parts[1]} ${query}`.trim() };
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

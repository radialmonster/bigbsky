const API_HOST = "https://public.api.bsky.app/xrpc";
const SEARCH_API_HOST = "https://api.bsky.app/xrpc";

export class ApiError extends Error {
  status: number;

  constructor(status: number, statusText: string) {
    super(`${status} ${statusText}`);
    this.status = status;
  }
}

export function isRateLimit(error: unknown) {
  // getJson throws our ApiError; the authed atproto agent (notifications,
  // bookmarks, writes) throws an XRPCError that also carries a numeric `status`.
  // Match both so a 429 reads as a rate limit regardless of the call path.
  if (error instanceof ApiError) {
    return error.status === 429;
  }
  return (error as { status?: number } | null)?.status === 429;
}

export function isNetworkError(error: unknown) {
  // fetch() rejects with a TypeError ("Failed to fetch") on network/CORS failures,
  // which also covers rate-limited responses returned without CORS headers. The
  // atproto agent rewraps that rejection, so also match the message text (its
  // XRPCError is not a TypeError instance).
  if (error instanceof TypeError) {
    return true;
  }
  const message = (error instanceof Error ? error.message : "").toLowerCase();
  return message.includes("failed to fetch") || message.includes("networkerror") || message.includes("network request failed");
}

// A feed generator (or other upstream service) being down, as opposed to our
// app or the viewer's network. The AppView returns 502/503/504 UpstreamFailure
// with "feed unavailable"; the authed agent surfaces the same message text.
export function isUpstreamFailure(error: unknown) {
  const status = error instanceof ApiError ? error.status : (error as { status?: number } | null)?.status;
  const message = (error instanceof Error ? error.message : "").toLowerCase();
  return (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    message.includes("feed unavailable") ||
    message.includes("upstreamfailure")
  );
}

export function rateLimitMessage(error: unknown) {
  if (isRateLimit(error)) {
    return "Bluesky rate limit reached. Pause a moment, then try again.";
  }
  if (isUpstreamFailure(error)) {
    return "This feed's provider isn't responding right now — the feed may be down or removed. Try again later, or pick another feed.";
  }
  if (isNetworkError(error)) {
    return "Network request failed — Bluesky may be rate-limiting or briefly unreachable. Try again.";
  }
  return error instanceof Error ? error.message : "Something went wrong loading this.";
}

export type Profile = {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  description?: string;
  pronouns?: string;
  associated?: { labeler?: boolean };
  website?: string;
  links?: Array<{ uri?: string; url?: string; title?: string }>;
  followersCount?: number;
  followsCount?: number;
  postsCount?: number;
  labels?: Array<{ val?: string; src?: string; uri?: string }>;
  verification?: { verifiedStatus?: string; trustedVerifierStatus?: string };
  // Viewer-relative state, only present on authenticated reads (the public
  // AppView omits it). `following`/`blocking` hold the record URIs when set.
  viewer?: {
    following?: string;
    followedBy?: string;
    muted?: boolean;
    blockedBy?: boolean;
    blocking?: string;
  };
};

export type FeedGeneratorView = {
  uri: string;
  cid?: string;
  did?: string;
  creator: Profile;
  displayName: string;
  description?: string;
  avatar?: string;
  likeCount?: number;
  likedByCount?: number;
  indexedAt?: string;
};

export type RichTextFacet = {
  index?: { byteStart?: number; byteEnd?: number };
  features?: Array<{ $type?: string; uri?: string; did?: string; tag?: string }>;
};

export type FeedPost = {
  uri: string;
  cid: string;
  author: Profile;
  record: {
    text?: string;
    createdAt?: string;
    embed?: unknown;
    reply?: {
      root?: { uri?: string; cid?: string };
      parent?: { uri?: string; cid?: string };
    };
    facets?: RichTextFacet[];
    langs?: string[];
    labels?: unknown;
  };
  embed?: unknown;
  // Set by the AppView once it has accepted an edit to the post.
  editedAt?: string;
  replyCount?: number;
  repostCount?: number;
  likeCount?: number;
  quoteCount?: number;
  labels?: Array<{
    val?: string;
    src?: string;
    uri?: string;
  }>;
  viewer?: {
    like?: string;
    repost?: string;
    bookmarked?: boolean;
    threadMuted?: boolean;
    replyDisabled?: boolean;
    embeddingDisabled?: boolean;
  };
  indexedAt?: string;
};

export type RecordEmbedView = {
  uri: string;
  cid?: string;
  author?: Profile;
  value?: {
    text?: string;
    createdAt?: string;
    embed?: unknown;
    facets?: RichTextFacet[];
  };
  embeds?: unknown[];
  labels?: unknown[];
  replyCount?: number;
  repostCount?: number;
  likeCount?: number;
  quoteCount?: number;
  indexedAt?: string;
  editedAt?: string;
  $type?: string;
};

export type FeedItem = {
  post: FeedPost;
  reason?: {
    by?: Profile;
    indexedAt?: string;
  };
  reply?: {
    root?: FeedPost;
    parent?: FeedPost;
  };
};

export type FeedResponse = {
  cursor?: string;
  feed: FeedItem[];
};

export type SearchPostsResponse = {
  cursor?: string;
  posts: FeedPost[];
};

export type ActorSearchResponse = {
  cursor?: string;
  actors: Profile[];
};

export type ThreadPostNode = {
  post: FeedPost;
  parent?: ThreadNode;
  replies?: ThreadNode[];
};

export type ThreadNode =
  | ThreadPostNode
  | {
      $type: string;
      message?: string;
    };

async function getJson<T>(path: string, params: Record<string, string>, signal?: AbortSignal, host = API_HOST): Promise<T> {
  const url = new URL(`${host}/${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));

  // The DevInspector (and its listener) only exist under import.meta.env.DEV,
  // so this per-request CustomEvent is dead weight in production — gate it.
  if (import.meta.env.DEV) {
    window.dispatchEvent(
      new CustomEvent("bigbsky:api-request", {
        detail: {
          host: url.host,
          path,
        },
      }),
    );
  }

  // Bound every request so a stalled TCP connection can't hold loading state (or
  // a hydration batch) open forever. Combine the caller's abort signal with a
  // 15s timeout when AbortSignal.any is available; fall back to the caller's
  // signal alone on older engines.
  const timeoutSignal =
    typeof AbortSignal !== "undefined" && "any" in AbortSignal && "timeout" in AbortSignal
      ? signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000)
      : signal;

  const response = await fetch(url, timeoutSignal ? { signal: timeoutSignal } : {});
  if (!response.ok) {
    // Surface the AppView's error body (e.g. {"error":"UpstreamFailure",
    // "message":"feed unavailable"}) instead of a bare status text.
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      detail = body.message || body.error || detail;
    } catch {
      // non-JSON error body; keep the status text
    }
    throw new ApiError(response.status, detail);
  }

  // The success path deserves the same guard as the error path above. A 2xx with
  // an empty/truncated body (a proxy returning 200 + empty, a mid-stream
  // truncation, or the 15s timeout aborting after headers) would otherwise throw
  // a raw SyntaxError instead of the ApiError callers are written to expect.
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(response.status, "Malformed response body");
  }
}

export function getFeed(feed: string, cursor?: string, signal?: AbortSignal) {
  return getJson<FeedResponse>(
    "app.bsky.feed.getFeed",
    {
      feed,
      limit: "30",
      ...(cursor ? { cursor } : {}),
    },
    signal,
  );
}

export function getFeedGenerator(feed: string, signal?: AbortSignal) {
  return getJson<{ view: FeedGeneratorView }>("app.bsky.feed.getFeedGenerator", { feed }, signal);
}

export type PopularFeedsResponse = {
  cursor?: string;
  feeds: FeedGeneratorView[];
};

export function getPopularFeedGenerators(limit = 12, signal?: AbortSignal, query?: string, cursor?: string) {
  return getJson<PopularFeedsResponse>(
    "app.bsky.unspecced.getPopularFeedGenerators",
    {
      limit: String(limit),
      ...(query?.trim() ? { query: query.trim() } : {}),
      ...(cursor ? { cursor } : {}),
    },
    signal,
  );
}

export type TrendingTopic = {
  topic: string;
  link: string;
  description?: string;
};

export type TrendingTopicsResponse = {
  topics: TrendingTopic[];
  suggested: TrendingTopic[];
};

export function getTrendingTopics(limit = 10, signal?: AbortSignal) {
  return getJson<TrendingTopicsResponse>(
    "app.bsky.unspecced.getTrendingTopics",
    { limit: String(limit) },
    signal,
  );
}

export type ListView = {
  uri: string;
  cid?: string;
  name: string;
  purpose?: string;
  description?: string;
  avatar?: string;
  listItemCount?: number;
  creator?: Profile;
  indexedAt?: string;
  // Viewer-relative state on authenticated reads. `blocked` holds the
  // listblock record URI when the viewer subscribes to this list as a block
  // list; `muted` is true when subscribed as a mute list.
  viewer?: {
    muted?: boolean;
    blocked?: string;
  };
};

export type ActorListsResponse = {
  cursor?: string;
  lists: ListView[];
};

export type LikesResponse = {
  uri: string;
  cursor?: string;
  likes: Array<{ actor: Profile; createdAt?: string; indexedAt?: string }>;
};

export type RepostedByResponse = {
  uri: string;
  cursor?: string;
  repostedBy: Profile[];
};

export type QuotesResponse = {
  uri: string;
  cursor?: string;
  posts: FeedPost[];
};

export function getLikes(uri: string, limit = 30, signal?: AbortSignal, cursor?: string) {
  return getJson<LikesResponse>("app.bsky.feed.getLikes", { uri, limit: String(limit), ...(cursor ? { cursor } : {}) }, signal);
}

export function getRepostedBy(uri: string, limit = 30, signal?: AbortSignal, cursor?: string) {
  return getJson<RepostedByResponse>("app.bsky.feed.getRepostedBy", { uri, limit: String(limit), ...(cursor ? { cursor } : {}) }, signal);
}

export function getQuotes(uri: string, limit = 30, signal?: AbortSignal, cursor?: string) {
  return getJson<QuotesResponse>("app.bsky.feed.getQuotes", { uri, limit: String(limit), ...(cursor ? { cursor } : {}) }, signal);
}

export function getActorLists(actor: string, limit = 30, signal?: AbortSignal, cursor?: string) {
  return getJson<ActorListsResponse>(
    "app.bsky.graph.getLists",
    { actor, limit: String(limit), ...(cursor ? { cursor } : {}) },
    signal,
  );
}

export function isListUri(uri: string) {
  return uri.includes("/app.bsky.graph.list/");
}

export function isFeedGeneratorUri(uri: string) {
  return uri.includes("/app.bsky.feed.generator/");
}

export function getListFeed(list: string, cursor?: string, signal?: AbortSignal) {
  return getJson<FeedResponse>(
    "app.bsky.feed.getListFeed",
    {
      list,
      limit: "30",
      ...(cursor ? { cursor } : {}),
    },
    signal,
  );
}

export function getList(list: string, signal?: AbortSignal) {
  return getJson<{ list: ListView; cursor?: string }>(
    "app.bsky.graph.getList",
    { list, limit: "1" },
    signal,
  );
}

export function getConnections(actor: string, kind: "followers" | "follows", cursor?: string, signal?: AbortSignal) {
  const params = { actor, limit: "50", ...(cursor ? { cursor } : {}) };
  return kind === "followers"
    ? getJson<{ followers: Profile[]; cursor?: string }>("app.bsky.graph.getFollowers", params, signal)
        .then(({ followers, cursor }) => ({ items: followers, cursor }))
    : getJson<{ follows: Profile[]; cursor?: string }>("app.bsky.graph.getFollows", params, signal)
        .then(({ follows, cursor }) => ({ items: follows, cursor }));
}

export interface StarterPack {
  uri: string;
  creator: Profile;
  record: { name?: string; description?: string };
  list?: { uri: string; listItemCount?: number };
  listItemsSample?: { subject: Profile }[];
  feeds?: FeedGeneratorView[];
}

export function getActorPacks(actor: string, cursor?: string, signal?: AbortSignal) {
  return getJson<{ starterPacks: StarterPack[]; cursor?: string }>("app.bsky.graph.getActorStarterPacks",
    { actor, ...(cursor ? { cursor } : {}) }, signal);
}

export function getPack(starterPack: string, signal?: AbortSignal) {
  return getJson<{ starterPack: StarterPack }>("app.bsky.graph.getStarterPack", { starterPack }, signal);
}

export function getMembers(list: string, cursor?: string, signal?: AbortSignal) {
  return getJson<{ items: { subject: Profile }[]; cursor?: string }>("app.bsky.graph.getList",
    { list, limit: "50", ...(cursor ? { cursor } : {}) }, signal);
}

export function getActorFeeds(actor: string, limit = 30, signal?: AbortSignal, cursor?: string) {
  return getJson<PopularFeedsResponse>(
    "app.bsky.feed.getActorFeeds",
    { actor, limit: String(limit), ...(cursor ? { cursor } : {}) },
    signal,
  );
}

export type AuthorFeedFilter = "posts_with_replies" | "posts_no_replies" | "posts_with_media" | "posts_with_video";

export function getAuthorFeed(actor: string, cursor?: string, signal?: AbortSignal, filter?: AuthorFeedFilter) {
  return getJson<FeedResponse>(
    "app.bsky.feed.getAuthorFeed",
    {
      actor,
      limit: "30",
      ...(filter ? { filter } : {}),
      ...(cursor ? { cursor } : {}),
    },
    signal,
  );
}

export function getProfile(actor: string, signal?: AbortSignal) {
  return getJson<Profile>("app.bsky.actor.getProfile", { actor }, signal);
}

export async function getPublicVideos(cursor?: string, signal?: AbortSignal): Promise<FeedResponse> {
  const page = await getJson<SearchPostsResponse>("app.bsky.feed.searchPostsV2",
    { hasVideo: "true", sort: "top", limit: "30", ...(cursor ? { cursor } : {}) }, signal, SEARCH_API_HOST);
  return { feed: page.posts.map((post) => ({ post })), cursor: page.cursor };
}

export type PostFilters = { author?: string; hashtag?: string };
export function searchPosts(query: string, sort: "top" | "latest", lang?: string, cursor?: string, signal?: AbortSignal, filters?: PostFilters) {
  return getJson<SearchPostsResponse>(
    "app.bsky.feed.searchPostsV2",
    {
      ...(query ? { query } : {}),
      ...(filters?.author ? { authors: filters.author } : {}),
      ...(filters?.hashtag ? { hashtags: filters.hashtag } : {}),
      sort: sort === "latest" ? "recent" : "top",
      // Without this only a recent window of posts is searched.
      allTime: "true",
      ...(lang ? { languages: lang } : {}),
      limit: "30",
      ...(cursor ? { cursor } : {}),
    },
    signal,
    SEARCH_API_HOST,
  );
}

export function searchActors(query: string, cursor?: string, signal?: AbortSignal) {
  return getJson<ActorSearchResponse>(
    "app.bsky.actor.searchActors",
    {
      q: query,
      limit: "30",
      ...(cursor ? { cursor } : {}),
    },
    signal,
  );
}

// Short-lived browser-local cache for handle -> DID resolution. Opening posts by
// handle (e.g. /profile/<handle>/post/<rkey>) re-resolves the same handle on
// every thread/profile load, so a brief cache removes repeated identical lookups
// while navigating. Handles can be reassigned, so the TTL is intentionally short
// (DIDs are the durable identifiers); DIDs passed in are returned without a
// lookup and never cached. Only successful resolutions are cached, and each call
// keeps its own AbortSignal (we deliberately don't share an in-flight promise
// across callers, so one caller's abort can't reject another's lookup).
const RESOLVE_HANDLE_TTL_MS = 5 * 60 * 1000;
// Hard cap so a pathological caller resolving thousands of distinct handles
// inside one TTL window (where the expiry sweep frees nothing) can't grow the
// Map without bound. Well above any realistic working set of handles on screen.
const RESOLVE_HANDLE_MAX_ENTRIES = 500;
const resolvedHandleCache = new Map<string, { did: string; expires: number }>();

export async function resolveHandle(handleOrDid: string, signal?: AbortSignal) {
  if (handleOrDid.startsWith("did:")) {
    return handleOrDid;
  }

  const cached = resolvedHandleCache.get(handleOrDid);
  if (cached && cached.expires > Date.now()) {
    return cached.did;
  }

  const result = await getJson<{ did: string }>(
    "com.atproto.identity.resolveHandle",
    { handle: handleOrDid },
    signal,
  );
  const now = Date.now();
  // Sweep expired entries on write so the Map is normally bounded by the number
  // of distinct handles resolved within one TTL window, rather than growing for
  // the lifetime of a long-lived tab. Entries are only ever read while live
  // (the `expires > now` check above), so dropping the expired ones is free.
  for (const [handle, entry] of resolvedHandleCache) {
    if (entry.expires <= now) {
      resolvedHandleCache.delete(handle);
    }
  }
  resolvedHandleCache.set(handleOrDid, {
    did: result.did,
    expires: now + RESOLVE_HANDLE_TTL_MS,
  });
  // The sweep above frees nothing when every entry is still live, so also evict
  // the oldest live entries (Map preserves insertion order) once over the cap.
  // This bounds worst-case memory even for a caller churning through more than
  // RESOLVE_HANDLE_MAX_ENTRIES distinct handles inside a single TTL window.
  while (resolvedHandleCache.size > RESOLVE_HANDLE_MAX_ENTRIES) {
    const oldest = resolvedHandleCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    resolvedHandleCache.delete(oldest);
  }
  return result.did;
}

export async function getPostThread(handleOrDid: string, rkey: string, signal?: AbortSignal) {
  const did = await resolveHandle(handleOrDid, signal);
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  return getPostThreadByUri(uri, signal);
}

export function getPostThreadByUri(uri: string, signal?: AbortSignal) {
  return getJson<{ thread: ThreadNode }>(
    "app.bsky.feed.getPostThread",
    {
      uri,
      depth: "100",
      parentHeight: "12",
    },
    signal,
  );
}

export function getEmbedImages(embed: unknown) {
  if (!embed || typeof embed !== "object") {
    return [];
  }

  type EmbedImage = {
    thumb?: string;
    thumbnail?: string;
    fullsize?: string;
    alt?: string;
    aspectRatio?: { width?: number; height?: number };
  };
  const normalize = (images: EmbedImage[]) =>
    images.map((image) => ({
      thumb: image.thumb ?? image.thumbnail,
      fullsize: image.fullsize,
      alt: image.alt,
      aspectRatio: image.aspectRatio,
    }));

  const candidate = embed as {
    images?: EmbedImage[];
    items?: EmbedImage[];
    media?: {
      images?: EmbedImage[];
      items?: EmbedImage[];
    };
  };
  if (Array.isArray(candidate.images)) {
    return normalize(candidate.images);
  }
  if (Array.isArray(candidate.items)) {
    return normalize(candidate.items);
  }

  if (Array.isArray(candidate.media?.images)) {
    return normalize(candidate.media.images);
  }

  return Array.isArray(candidate.media?.items) ? normalize(candidate.media.items) : [];
}

export type ExternalEmbed = {
  uri?: string;
  title?: string;
  description?: string;
  thumb?: string;
  // Extra details the AppView adds for long-form and publication links.
  readingTime?: number;
  source?: { title?: string };
  associatedProfiles?: Array<{ handle?: string; displayName?: string }>;
};

export function getExternalEmbed(embed: unknown): ExternalEmbed | null {
  if (!embed || typeof embed !== "object") {
    return null;
  }

  const candidate = embed as {
    external?: ExternalEmbed;
    media?: {
      external?: ExternalEmbed;
    };
  };
  return candidate.external ?? candidate.media?.external ?? null;
}

export type VideoEmbed = {
  type?: string;
  playlist?: string;
  thumbnail?: string;
  aspectRatio?: { width?: number; height?: number };
  alt?: string;
  isGif?: boolean;
};

export function getVideoEmbed(embed: unknown): VideoEmbed | null {
  if (!embed || typeof embed !== "object") {
    return null;
  }

  const candidate = embed as {
    $type?: string;
    playlist?: string;
    thumbnail?: string;
    aspectRatio?: { width?: number; height?: number };
    alt?: string;
    media?: {
      $type?: string;
      playlist?: string;
      thumbnail?: string;
      aspectRatio?: { width?: number; height?: number };
      alt?: string;
      presentation?: string;
    };
    presentation?: string;
  };
  const video = candidate.playlist || candidate.thumbnail ? candidate : candidate.media;
  if (!video?.playlist && !video?.thumbnail) {
    return null;
  }

  return {
    type: video.$type,
    playlist: video.playlist,
    thumbnail: video.thumbnail,
    aspectRatio: video.aspectRatio,
    alt: video.alt,
    isGif: video.presentation === "gif",
  };
}

export function getRecordEmbed(embed: unknown) {
  if (!embed || typeof embed !== "object") {
    return null;
  }

  const candidate = embed as {
    record?: RecordEmbedView | { $type?: string; message?: string; record?: RecordEmbedView | { $type?: string; message?: string } };
  };
  const recordContainer = candidate.record;
  const record =
    recordContainer && typeof recordContainer === "object" && "record" in recordContainer
      ? recordContainer.record
      : recordContainer;
  if (!record || typeof record !== "object" || !("uri" in record)) {
    return null;
  }
  // The not-found / blocked / detached record variants also carry `uri` but no
  // author or content, so they'd pass the guard above and render as an empty
  // quote card ("Quoted post has no plain text."). Drop them by $type so only a
  // renderable record embed (viewRecord, or a generator/list/starter-pack view)
  // survives.
  const recordType = (record as { $type?: string }).$type;
  if (typeof recordType === "string" && /viewNotFound|viewBlocked|viewDetached/i.test(recordType)) {
    return null;
  }

  return record as RecordEmbedView;
}

// Hydrated AppView embed view types that BigBsky renders locally. Used to detect
// posts that carry an embed shape we don't know how to display, so we can show a
// generic fallback notice instead of silently dropping the content.
const KNOWN_EMBED_VIEW_TYPES = new Set([
  "app.bsky.embed.images#view",
  "app.bsky.embed.video#view",
  "app.bsky.embed.external#view",
  "app.bsky.embed.record#view",
  "app.bsky.embed.recordWithMedia#view",
]);

// Returns the embed's `$type` when it is a recognizable-but-unsupported embed
// view, or null when the embed is absent, untyped, or a type we already render.
// The caller should still confirm none of the known extractors produced output
// before showing a fallback, so a future/unknown shape that happens to reuse a
// known field (e.g. `images`) is not double-flagged.
export function getUnknownEmbedType(embed: unknown): string | null {
  if (!embed || typeof embed !== "object") {
    return null;
  }
  const type = (embed as { $type?: unknown }).$type;
  if (typeof type !== "string" || type.length === 0) {
    return null;
  }
  if (KNOWN_EMBED_VIEW_TYPES.has(type)) {
    return null;
  }
  return type;
}

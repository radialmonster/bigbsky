import { signInOptions, subscriptionUri } from "./lib/feedSubscription";
import { EDIT_MIN_ACCOUNT_AGE_MS } from "./lib/postEditing";
import { splitTextForThread } from "./lib/threads";
import { uploadVideoBlob } from "./lib/video";
import type { BrowserOAuthClient, OAuthSession } from "@atproto/oauth-client-browser";
import type { AuthorFeedFilter, FeedResponse, ListView, Profile, SearchPostsResponse, ThreadNode } from "./api";
// Static import: api.ts is already in the main chunk (App.tsx imports it
// statically), so dynamically importing these public fallbacks cannot split
// them into a separate chunk — it only triggers Vite's mixed-import warning.
import {
  getAuthorFeed,
  getFeed,
  getPostThread,
  getPostThreadByUri,
  getProfile,
  resolveHandle,
  searchPosts,
} from "./api";
import {
  safeLocalStorageGet,
  safeLocalStorageRemove,
  safeLocalStorageSet,
} from "./lib/storage";
import {
  createIdentityResolver,
  type IdentityResolver,
  type ResolveIdentityOptions,
} from "@atproto-labs/identity-resolver";
import { AtprotoDohHandleResolver } from "@atproto-labs/handle-resolver";

const productionClientId = "https://bigbsky.com/oauth-client-metadata.json";
// Primary handle->DID host. The OAuth client resolves a typed handle through
// this first; if it is unreachable (e.g. regionally blocked) sign-in fails with
// "Failed to resolve identity" before the account is ever contacted.
const handleResolver = "https://bsky.social";
// Independent fallback for handle->DID: DNS-over-HTTPS reads the _atproto TXT
// record via Cloudflare, and the well-known path hits the handle's own domain,
// so neither hop depends on bsky.social.
const handleResolverFallback = "https://cloudflare-dns.com/dns-query";
const appViewDid = "did:web:api.bsky.app";
const appViewServiceType = "bsky_appview";
const activeDidKey = "bigbsky:auth:active-did";
const activeHandleKey = "bigbsky:auth:active-handle";
const oauthDatabaseName = "@atproto-oauth-client";

let clientPromise: Promise<BrowserOAuthClient> | null = null;
// Retained so authenticated reads (e.g. the signed-in user's saved feeds) can
// reuse the active OAuth session instead of re-restoring it.
let activeSession: OAuthSession | null = null;
// In-flight session restore, shared so concurrent ensureSession() callers on a
// cold start don't each fire a client.restore() racing on the IndexedDB lock.
let restorePromise: Promise<OAuthSession> | null = null;

// Set while signOut()/clearOAuthLocalSession() run their own intentional
// teardown. The OAuth library's revoke()/delStored() fire the onSessionDeleted hook as
// part of that teardown; suppress our reactive handling then so we don't fight
// the explicit sign-out (which already resets state and notifies the UI).
let teardownInProgress = false;

// Notified when the OAuth library deletes a session out from under us —
// server-side token revocation (e.g. via Bluesky's account UI), a failed
// refresh, an invalid/expired session, or a sign-out in another tab. Wired
// centrally through the client's onSessionDeleted hook (see getClient) so it's caught
// no matter which authed read/write triggered the refresh, instead of letting
// a raw "session deleted" error propagate while activeSession stays cached.
type SessionInvalidatedListener = (did: string) => void;
let sessionInvalidatedListener: SessionInvalidatedListener | null = null;

export function setSessionInvalidatedListener(listener: SessionInvalidatedListener | null) {
  sessionInvalidatedListener = listener;
}

// React to the library deleting a stored session. The library has already
// removed it from its own IndexedDB store, so this only drops BigBsky's cached
// pointers (in-memory session + the did/handle hints) — it must NOT
// deleteDatabase (that is sign-out's job). Idempotent, and a no-op during our
// own intentional teardown. Notifies the app so the signed-in UI can fall back
// to signed-out.
function handleSessionInvalidated(did: string) {
  if (teardownInProgress) {
    return;
  }
  // Ignore a delete for a different account than the one we consider active
  // (e.g. a stale cross-tab event) so it can't wipe the current session.
  const activeDid = safeLocalStorageGet(activeDidKey);
  if (activeDid && did && activeDid !== did) {
    return;
  }
  activeSession = null;
  restorePromise = null;
  safeLocalStorageRemove(activeDidKey);
  safeLocalStorageRemove(activeHandleKey);
  sessionInvalidatedListener?.(did);
}

function asAppViewAgent(agent: InstanceType<typeof import("@atproto/api").Agent>) {
  return agent.withProxy(appViewServiceType, appViewDid);
}

async function readPostBookmarked(agent: InstanceType<typeof import("@atproto/api").Agent>, uri: string): Promise<boolean> {
  const response = await asAppViewAgent(agent).app.bsky.feed.getPostThread({ uri, depth: 0, parentHeight: 0 });
  const thread = response.data.thread as ThreadNode;
  return "post" in thread ? !!thread.post.viewer?.bookmarked : false;
}

function isDeletedSessionError(error: unknown) {
  return /session.*deleted|deleted.*session/i.test(String(error));
}

export type SubscribedFeed = {
  uri: string;
  displayName: string;
  description?: string;
  creatorHandle?: string;
  avatar?: string;
  pinned: boolean;
};

export type AuthSnapshot = {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  followersCount?: number;
  followsCount?: number;
  postsCount?: number;
  restoredFromCallback?: boolean;
};

export type AuthState = {
  status: "checking" | "signed-out" | "signing-in" | "signing-out" | "signed-in" | "callback" | "error";
  session: AuthSnapshot | null;
  message?: string;
};

export type AuthInitResult = {
  subscribe?: string;
  session: AuthSnapshot | null;
  status: "signed-out" | "restored" | "callback" | "error";
  message?: string;
  // Background profile hydration (display name / avatar / counts). Present only
  // on the restore path, which returns a fast snapshot built from the persisted
  // did/handle. Resolves with the hydrated fields, or null if the profile read
  // fails (the caller keeps the fast snapshot). Consumed by App.tsx to fill in
  // identity fields after the feed has already started loading.
  profilePromise?: Promise<Partial<AuthSnapshot> | null>;
};

function isLoopbackOrigin() {
  return window.location.hostname === "127.0.0.1" || window.location.hostname === "[::1]" || window.location.hostname === "localhost";
}

async function getClientId() {
  if (!isLoopbackOrigin()) {
    return productionClientId;
  }

  const [{ buildLoopbackClientId }, { OAUTH_SCOPE }] = await Promise.all([
    import("@atproto/oauth-client-browser"),
    import("./scopes"),
  ]);
  // The loopback client id carries its metadata in the query string. Append our
  // scope so localhost auth requests the same permissions as production (the
  // hosted oauth-client-metadata.json), instead of the bare `atproto` default.
  const loopbackClientId = buildLoopbackClientId({
    hostname: window.location.hostname,
    port: window.location.port,
    pathname: "/",
  });
  return `${loopbackClientId}&scope=${encodeURIComponent(OAUTH_SCOPE)}`;
}

// True when the current URL is an OAuth authorization callback: it carries
// `state` + (`code` | `error`) AND the app is on a redirect-URI path. BigBsky
// uses the atproto SDK's default "fragment" response mode (neither the hosted
// oauth-client-metadata.json nor the loopback client id sets response_mode, so
// callback params land in location.hash), which is why we read the hash — a
// search-only restriction (#4) would break real callbacks. The path gate
// mirrors the SDK's findRedirectUrl(): production redirects to /oauth/callback
// (the metadata redirect_uris) and the loopback client id (buildLoopbackClientId
// with pathname "/") redirects to "/", so a stray #state=…&error=… fragment on
// any other route can't falsely trip the callback view.
export function looksLikeOAuthCallback() {
  const params = new URLSearchParams(
    window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.search,
  );
  if (!(params.has("state") && (params.has("code") || params.has("error")))) {
    return false;
  }
  const path = window.location.pathname;
  return path === "/oauth/callback" || (isLoopbackOrigin() && path === "/");
}

// Tries identity resolvers in order, falling through on failure so a blocked
// primary host yields to an independent fallback instead of hard-failing. An
// aborted signal short-circuits the remaining attempts.
class FallbackIdentityResolver implements IdentityResolver {
  constructor(private readonly resolvers: readonly IdentityResolver[]) {}

  async resolve(identifier: string, options?: ResolveIdentityOptions) {
    let lastError: unknown = new Error("Identity resolution failed.");
    for (const resolver of this.resolvers) {
      options?.signal?.throwIfAborted();
      try {
        return await resolver.resolve(identifier, options);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }
}

function buildIdentityResolver(): IdentityResolver {
  const primary = createIdentityResolver({ handleResolver });
  const fallback = createIdentityResolver({
    handleResolver: new AtprotoDohHandleResolver({ dohEndpoint: handleResolverFallback }),
  });
  return new FallbackIdentityResolver([primary, fallback]);
}

async function getClient() {
  clientPromise ??= (async () => {
    const [{ BrowserOAuthClient }, clientId] = await Promise.all([import("@atproto/oauth-client-browser"), getClientId()]);
    return BrowserOAuthClient.load({
      clientId,
      identityResolver: buildIdentityResolver(),
      // Centralized revoked/deleted-session handling: the library calls this
      // whenever it removes a session from its store (token revoked, refresh
      // failed, invalid session, or a sign-out in another tab), regardless of
      // which authed call triggered it.
      onSessionDeleted: (sub) => handleSessionInvalidated(sub),
    });
  })();
  return clientPromise;
}

// Fast snapshot produced WITHOUT a network round-trip: the DID comes from the
// session itself (Agent construction is synchronous, no network) and the handle
// from the hint persisted alongside the DID on the last successful load. This is
// the returning-user path: the persisted handle is written together with the DID
// (and cleared together on sign-out), so it matches the restored session. If the
// handle is stale (the user changed it since last visit), the background
// hydration below corrects it shortly after — it never affects which feed loads,
// only identity display.
async function buildFastSnapshot(session: OAuthSession, restoredFromCallback = false): Promise<AuthSnapshot> {
  activeSession = session;
  const { Agent } = await import("@atproto/api");
  const did = new Agent(session).accountDid;
  const handle = safeLocalStorageGet(activeHandleKey) ?? "";
  safeLocalStorageSet(activeDidKey, did);
  return { did, handle, restoredFromCallback };
}

// Background profile hydration: fetch display name / avatar / counts and refresh
// the persisted handle hint. Returns null on failure so the caller keeps the fast
// snapshot rather than surfacing a profile-read error — a transient AppView/PDS
// hiccup never blocks the signed-in experience.
async function hydrateSessionProfile(session: OAuthSession): Promise<Partial<AuthSnapshot> | null> {
  try {
    const { Agent } = await import("@atproto/api");
    const agent = new Agent(session);
    const profile = await agent.getProfile({ actor: agent.accountDid });
    const data = profile.data as Profile;
    if (data.handle) {
      safeLocalStorageSet(activeHandleKey, data.handle);
    }
    return {
      handle: data.handle,
      displayName: data.displayName,
      avatar: data.avatar,
      followersCount: data.followersCount,
      followsCount: data.followsCount,
      postsCount: data.postsCount,
    };
  } catch {
    return null;
  }
}

export async function initAuthSession(): Promise<AuthInitResult> {
  try {
    const hasCallback = looksLikeOAuthCallback();
    // Use the throw-safe reader (like the rest of the module): a raw getItem
    // throws SecurityError in private-mode / storage-disabled contexts, which
    // would land the user on the "error" view instead of the signed-out view.
    const activeDid = safeLocalStorageGet(activeDidKey);
    if (!hasCallback && !activeDid) {
      return { session: null, status: "signed-out" };
    }

    const client = await getClient();
    const result = await client.init();
    if (result?.session) {
      // client.init() resolves BOTH the OAuth callback and the silent
      // returning-user restore (initRestore reads the persisted (sub) and calls
      // restore()). Only the callback carries "state"; a plain restore does not.
      const isCallback = "state" in result;
      if (isCallback) {
        // Callback path: the token exchange already succeeded here, so never let
        // a transient profile read turn it into a "sign-in didn't finish" error.
        // Return the fast snapshot (DID comes from the session itself, no network)
        // and hydrate the profile in the background. The persisted handle hint may
        // belong to a different account, but buildFastSnapshot never overwrites the
        // handle and hydrateSessionProfile corrects it once it lands — matching the
        // returning-user restore path below.
        return {
          session: await buildFastSnapshot(result.session, true),
          status: "callback",
          subscribe: subscriptionUri(result.state),
          profilePromise: hydrateSessionProfile(result.session),
        };
      }
      // Returning-user restore (the common path): return the fast snapshot
      // immediately and hydrate display fields in the background. This moves
      // getProfile off the critical path — the feed loader keys off signedInDid
      // (present in the fast snapshot), so it starts as soon as the session is
      // restored instead of after the profile round-trip. profilePromise is
      // consumed by App.tsx to merge the hydrated fields into authState once
      // they land.
      return {
        session: await buildFastSnapshot(result.session),
        status: "restored",
        profilePromise: hydrateSessionProfile(result.session),
      };
    }

    if (activeDid) {
      // Fallback restore: client.init() returned no session (the atproto (sub)
      // hint was missing) but our own active-did survived. Same fast path.
      const restored = await client.restore(activeDid);
      return {
        session: await buildFastSnapshot(restored),
        status: "restored",
        profilePromise: hydrateSessionProfile(restored),
      };
    }

    return { session: null, status: "signed-out" };
  } catch (error) {
    if (isDeletedSessionError(error)) {
      await clearOAuthLocalSession();
      return { session: null, status: "signed-out" };
    }

    return {
      session: null,
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

// Turns a sign-in failure into a message an end user can act on. The raw error
// is usually the OAuth client's "Failed to resolve identity: ..." wrapper; we
// walk the cause chain to tell a network/region block (bsky.social unreachable)
// apart from a bad handle, since both surface as the same identity error. The
// original error is preserved as `cause` for devtools/support.
function describeSignInError(error: unknown, input: string): string {
  const parts: string[] = [];
  // Depth-capped so a self-referential `cause` chain can't spin forever.
  let depth = 0;
  for (let cause: unknown = error; cause instanceof Error && depth < 10; cause = (cause as Error & { cause?: unknown }).cause) {
    parts.push(cause.name, cause.message);
    depth += 1;
  }
  const detail = parts.join(" ").toLowerCase();
  const whom = input ? `"${input}"` : "that account";

  const invalidHandle =
    detail.includes("invalid handle") ||
    detail.includes("does not resolve") ||
    detail.includes("does not include the handle");

  const network =
    detail.includes("failed to fetch") ||
    detail.includes("networkerror") ||
    detail.includes("network request failed") ||
    detail.includes("load failed") ||
    detail.includes("timed out") ||
    detail.includes("timeout") ||
    detail.includes("cors") ||
    detail.includes("err_blocked") ||
    detail.includes("blocked by response") ||
    detail.includes("econnrefused") ||
    detail.includes("enotfound") ||
    /\b5\d{2}\b/.test(detail);

  // Bluesky fetches our client metadata from its servers; when the host blocks
  // that, the fault is ours and no change to the handle or network will help.
  if (detail.includes("client metadata") || detail.includes("invalid_client_metadata")) {
    return "BigBsky sign-in is broken at our end: Bluesky could not read this site\u0027s sign-in settings. Please try again later, or report it on GitHub.";
  }

  if (invalidHandle) {
    return `BigBsky couldn't resolve ${whom}. Make sure it's your full Bluesky handle (e.g. name.bsky.social), a DID, or a PDS URL — not an email address.`;
  }

  if (network) {
    return `BigBsky couldn't reach Bluesky's sign-in servers to resolve ${whom}. This is usually a network or regional block of bsky.social, not a problem with your account. Try another network or a VPN, then sign in again.`;
  }

  return `BigBsky couldn't resolve ${whom}. If the handle is correct, your network may be blocking Bluesky (bsky.social) — try another network or a VPN, then try again.`;
}

export async function startSignIn(input: string, subscribe?: string, create = false) {
  const client = await getClient();
  const normalized = input.trim().replace(/^@+/, "");
  try {
    await client.signIn(normalized, signInOptions(subscribe, create));
  } catch (error) {
    throw new Error(describeSignInError(error, normalized), { cause: error });
  }
}

// Best-effort close of the cached OAuth client's IndexedDB connection (and its
// listeners). This only closes the handle; clearOAuthSessionStorage below does
// the delete, which an open connection would block.
async function disposeCachedClient(): Promise<void> {
  if (!clientPromise) {
    return;
  }
  try {
    await (await clientPromise).dispose();
  } catch {
    // Disposal must not turn a successful revoke into a sign-out warning.
  }
}

export async function signOut(did?: string) {
  let revokeWarning: string | undefined;

  // client.revoke() deletes the session from the library store, which fires the
  // onSessionDeleted hook; suppress the reactive handler for our own intentional
  // teardown so it doesn't race the explicit state reset below.
  teardownInProgress = true;
  try {
    try {
      if (did) {
        const client = await getClient();
        await client.revoke(did);
      }
    } catch (error) {
      revokeWarning = error instanceof Error ? error.message : String(error);
    }

    // Close the client's IndexedDB connection BEFORE deleting the OAuth DB, so
    // deleteDatabase isn't blocked by the open handle.
    await disposeCachedClient();

    // Drop the cached OAuth client unconditionally: even a DID-less signOut()
    // must not leak the client into the next session's init().
    clientPromise = null;
    restorePromise = null;
    activeSession = null;
    safeLocalStorageRemove(activeDidKey);
    safeLocalStorageRemove(activeHandleKey);
    const clearResult = await clearOAuthSessionStorage();
    // A "blocked" clear means a connection kept the OAuth DB on disk past the
    // timeout — do not report a clean sign-out: a later init() could resurrect
    // the lingering session. Surface it as a warning so the UI can tell the user
    // to close other tabs and retry.
    if (clearResult.outcome === "blocked") {
      const blockedWarning =
        "The local sign-in could not be fully cleared because another tab or window is still holding the browser storage open. Close other tabs and sign out again to finish removing it locally.";
      revokeWarning = revokeWarning ? `${revokeWarning} ${blockedWarning}` : blockedWarning;
    }
  } finally {
    teardownInProgress = false;
  }
  return revokeWarning;
}

export async function clearOAuthLocalSession(): Promise<ClearOAuthSessionResult> {
  teardownInProgress = true;
  try {
    activeSession = null;
    // Close the client's connection before deleting the DB (same reason as
    // signOut): unlike signOut this path never disposed the client, so its open
    // handle could block deleteDatabase and leave a signed-out session on disk
    // for a later init() to resurrect.
    await disposeCachedClient();
    clientPromise = null;
    safeLocalStorageRemove(activeDidKey);
    safeLocalStorageRemove(activeHandleKey);
    return await clearOAuthSessionStorage();
  } finally {
    teardownInProgress = false;
  }
}

// Authenticated reverse-chronological "Following" home timeline. Returns an
// empty feed when signed out. Same shape as the public getFeed response so the
// app's feed loader can treat it like any other source.
export async function getFollowingTimeline(cursor?: string, signal?: AbortSignal): Promise<FeedResponse> {
  const session = await ensureSession();
  if (!session) {
    return { feed: [] };
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.feed.getTimeline(
    { limit: 30, ...(cursor ? { cursor } : {}) },
    signal ? { signal } : undefined,
  );
  return {
    feed: (response.data.feed ?? []) as unknown as FeedResponse["feed"],
    cursor: response.data.cursor,
  };
}

// Authenticated feed-generator read. Many feeds (e.g. a "mentions" or
// personalized feed) require the viewer's identity and fail on the public
// AppView, so when signed in we route getFeed through the user's session.
// Falls back to the public endpoint if there is no active session.
export async function getFeedAuthed(feedUri: string, cursor?: string, signal?: AbortSignal): Promise<FeedResponse> {
  const session = await ensureSession();
  if (!session) {
    return getFeed(feedUri, cursor, signal);
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.feed.getFeed(
    { feed: feedUri, limit: 30, ...(cursor ? { cursor } : {}) },
    signal ? { signal } : undefined,
  );
  return {
    feed: (response.data.feed ?? []) as unknown as FeedResponse["feed"],
    cursor: response.data.cursor,
  };
}

async function ensureSession(): Promise<OAuthSession | null> {
  if (activeSession) {
    return activeSession;
  }
  const activeDid = safeLocalStorageGet(activeDidKey);
  if (!activeDid) {
    return null;
  }
  // De-dup concurrent restores: on cold start several authed read paths call
  // ensureSession() at once, and each unmemoized client.restore(activeDid)
  // races on the OAuth client's IndexedDB lock. Share one in-flight restore.
  restorePromise ??= (async () => {
    const client = await getClient();
    return client.restore(activeDid);
  })();
  try {
    activeSession = await restorePromise;
  } finally {
    restorePromise = null;
  }
  return activeSession;
}

// The atproto OAuth authorization server (the data PDS for self-hosted accounts,
// or the entryway like https://bsky.social for Bluesky-hosted accounts) serves a
// web-based account-management UI at `/account`: review/sign out device sessions,
// review/revoke the OAuth apps you've authorized, and change your password. See
// https://atproto.com/guides/account-management. A browser OAuth public client
// can't manage sessions itself, so we just link users to it. The host is the
// session's authorization-server `issuer` (NOT the data PDS host, which 404s on
// /account for Bluesky-hosted accounts). Returns null when signed out / unknown.
export async function getAccountManagementUrl(): Promise<string | null> {
  const session = await ensureSession();
  const issuer = session?.serverMetadata?.issuer;
  if (!issuer) {
    return null;
  }
  try {
    return new URL("/account", issuer).toString();
  } catch {
    return null;
  }
}

async function readSavedFeeds(session: OAuthSession, pending?: { uri: string; did: string }) {
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const prefsResponse = await agent.app.bsky.actor.getPreferences();
  const preferences = (prefsResponse.data?.preferences ?? []) as Array<Record<string, unknown>>;

  // Preserve saved-feed order and pinned state. Support both the current
  // savedFeedsPrefV2 (typed items) and the legacy savedFeedsPref (uri arrays).
  const orderedUris: string[] = [];
  const pinnedByUri = new Map<string, boolean>();
  const isGeneratorUri = (value: unknown): value is string =>
    typeof value === "string" && value.includes("app.bsky.feed.generator");

  for (const pref of preferences) {
    const type = pref.$type;
    if (type === "app.bsky.actor.defs#savedFeedsPrefV2" && Array.isArray(pref.items)) {
      for (const item of pref.items as Array<Record<string, unknown>>) {
        if (item.type === "feed" && isGeneratorUri(item.value)) {
          if (!pinnedByUri.has(item.value)) {
            orderedUris.push(item.value);
          }
          pinnedByUri.set(item.value, pinnedByUri.get(item.value) || !!item.pinned);
        }
      }
    } else if (type === "app.bsky.actor.defs#savedFeedsPref") {
      const pinnedSet = new Set((Array.isArray(pref.pinned) ? pref.pinned : []) as string[]);
      for (const uri of (Array.isArray(pref.saved) ? pref.saved : []) as string[]) {
        if (isGeneratorUri(uri)) {
          if (!pinnedByUri.has(uri)) {
            orderedUris.push(uri);
          }
          pinnedByUri.set(uri, pinnedByUri.get(uri) || pinnedSet.has(uri));
        }
      }
    }
  }

  if (pending) {
    if (agent.accountDid !== pending.did || session !== activeSession) throw new Error("Account changed.");
    if (!pinnedByUri.has(pending.uri)) {
      await agent.addSavedFeeds([{ type: "feed", value: pending.uri, pinned: true }]);
      orderedUris.push(pending.uri);
      pinnedByUri.set(pending.uri, true);
    }
  }

  return { agent, orderedUris, pinnedByUri };
}

// Resolve My Feeds, optionally completing a subscription from the OAuth callback.
export async function getSubscribedFeeds(pending?: { uri: string; did: string }): Promise<SubscribedFeed[]> {
  const session = await ensureSession();
  if (!session) {
    if (pending) throw new Error("Session ended.");
    return [];
  }

  const { agent, orderedUris, pinnedByUri } = await readSavedFeeds(session, pending);
  if (orderedUris.length === 0) {
    return [];
  }

  // Resolve feed-generator metadata in batches (getFeedGenerators caps inputs).
  type GeneratorMeta = {
    uri: string;
    displayName?: string;
    description?: string;
    avatar?: string;
    creator?: { handle?: string };
  };
  const metaByUri = new Map<string, GeneratorMeta>();
  for (let index = 0; index < orderedUris.length; index += 50) {
    const chunk = orderedUris.slice(index, index + 50);
    const generators = await agent.app.bsky.feed.getFeedGenerators({ feeds: chunk }).catch((error) => {
      // A metadata outage must not invite another write after a successful save.
      if (!pending) throw error;
      return { data: { feeds: [] } };
    });
    for (const view of generators.data?.feeds ?? []) {
      metaByUri.set(view.uri, view as GeneratorMeta);
    }
  }

  return orderedUris
    .map((uri): SubscribedFeed | null => {
      const view: GeneratorMeta | undefined = metaByUri.get(uri)
        ?? (pending?.uri === uri ? { uri, displayName: uri.split("/").pop() } : undefined);
      if (!view) {
        return null;
      }
      return {
        uri,
        displayName: view.displayName || "Feed",
        description: view.description,
        creatorHandle: view.creator?.handle,
        avatar: view.avatar,
        pinned: pinnedByUri.get(uri) ?? false,
      };
    })
    .filter((feed): feed is SubscribedFeed => feed !== null);
}

export type MyLists = { owned: ListView[]; subscribed: ListView[] };

// Fetch the signed-in user's real Bluesky lists: the lists they created/own
// (`app.bsky.graph.getLists` for their DID — both curation and moderation
// lists) plus curation lists they subscribe to (pinned/saved as `type: "list"`
// in their saved-feeds preferences). Returns empty arrays when signed out. A
// real authenticated read through the user's session; reads already in scope.
export async function getMyLists(): Promise<MyLists> {
  const session = await ensureSession();
  if (!session) {
    return { owned: [], subscribed: [] };
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const did = agent.did;
  if (!did) {
    return { owned: [], subscribed: [] };
  }

  // Lists the user created/owns.
  const ownedResponse = await agent.app.bsky.graph.getLists({ actor: did, limit: 100 });
  const owned = (ownedResponse.data?.lists ?? []) as unknown as ListView[];
  const ownedUris = new Set(owned.map((list) => list.uri));

  // Curation lists subscribed to (saved as feeds with type "list").
  let subscribedUris: string[] = [];
  try {
    const prefsResponse = await agent.app.bsky.actor.getPreferences();
    const preferences = (prefsResponse.data?.preferences ?? []) as Array<Record<string, unknown>>;
    for (const pref of preferences) {
      if (pref.$type === "app.bsky.actor.defs#savedFeedsPrefV2" && Array.isArray(pref.items)) {
        for (const item of pref.items as Array<Record<string, unknown>>) {
          if (item.type === "list" && typeof item.value === "string" && !ownedUris.has(item.value)) {
            subscribedUris.push(item.value);
          }
        }
      }
    }
  } catch {
    // Non-fatal: just show owned lists.
  }
  subscribedUris = Array.from(new Set(subscribedUris));

  // Resolve each subscribed list's metadata.
  const subscribed: ListView[] = [];
  for (const uri of subscribedUris) {
    try {
      const response = await agent.app.bsky.graph.getList({ list: uri, limit: 1 });
      if (response.data?.list) {
        subscribed.push(response.data.list as unknown as ListView);
      }
    } catch {
      // Skip lists that fail to resolve (deleted, blocked creator, etc.).
    }
  }

  return { owned, subscribed };
}

// Subscribe the signed-in user to a feed generator ("Follow") by adding it to
// their AT Protocol saved feeds (pinned), via the official preference helper.
// This is a real authenticated write routed through the user's session/PDS — no
// BigBsky backend. Throws if signed out.
export async function followFeed(feedUri: string, did: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to follow feeds.");
  }
  await readSavedFeeds(session, { uri: feedUri, did });
}

// Remove a feed generator from the signed-in user's saved feeds. The remove API
// takes the saved-feed item id, so read preferences to map the feed URI to its
// id first. Throws if signed out.
export async function unfollowFeed(feedUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage feeds.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const prefsResponse = await agent.app.bsky.actor.getPreferences();
  const preferences = (prefsResponse.data?.preferences ?? []) as Array<Record<string, unknown>>;
  const ids: string[] = [];
  for (const pref of preferences) {
    if (pref.$type === "app.bsky.actor.defs#savedFeedsPrefV2" && Array.isArray(pref.items)) {
      for (const item of pref.items as Array<Record<string, unknown>>) {
        if (item.type === "feed" && item.value === feedUri && typeof item.id === "string") {
          ids.push(item.id);
        }
      }
    }
  }
  if (ids.length > 0) {
    await agent.removeSavedFeeds(ids);
  }
}

// Persist a feed-generator ordering back to the signed-in user's AT Protocol
// saved-feeds preference so the order syncs across devices/clients (instead of
// staying browser-local). `orderedFeedUris` is the desired order of feed
// generators; only feed-type saved items are reordered relative to each other —
// non-feed items (the Following timeline, saved lists) keep their original
// positions and pinned state. A real authenticated write routed through the
// user's session/PDS via the official `overwriteSavedFeeds` helper, which
// preserves each item's id/pinned and only changes the array order. No-ops (no
// write) when the order is already current, when signed out, or when the account
// only has the legacy `savedFeedsPref` (no V2 items to reorder).
export async function syncSavedFeedsOrder(orderedFeedUris: string[]): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to sync feed order.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const prefsResponse = await agent.app.bsky.actor.getPreferences();
  const preferences = (prefsResponse.data?.preferences ?? []) as Array<Record<string, unknown>>;

  type SavedItem = { id: string; type: string; value: string; pinned: boolean };
  let items: SavedItem[] | null = null;
  for (const pref of preferences) {
    if (pref.$type === "app.bsky.actor.defs#savedFeedsPrefV2" && Array.isArray(pref.items)) {
      items = (pref.items as Array<Record<string, unknown>>).map((item) => ({
        id: String(item.id ?? ""),
        type: String(item.type ?? ""),
        value: String(item.value ?? ""),
        pinned: !!item.pinned,
      }));
      break;
    }
  }
  if (!items || items.length === 0) {
    // Nothing to reorder (signed-out handled above; legacy-only or empty prefs).
    return;
  }

  // Desired order for feed-generator items only. Feeds absent from the desired
  // list keep their original relative order after the ordered ones.
  const rank = new Map(orderedFeedUris.map((uri, index) => [uri, index] as const));
  const fallback = orderedFeedUris.length;
  const feedItems = items.filter((item) => item.type === "feed");
  const orderedFeedItems = feedItems
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      // Stable sort: rank by desired position, tie-break on original index so
      // unranked feeds keep their relative order after the ordered ones.
      const ra = rank.get(a.item.value) ?? fallback;
      const rb = rank.get(b.item.value) ?? fallback;
      return ra - rb || a.index - b.index;
    })
    .map((entry) => entry.item);

  // Skip the write when the feed order is already current.
  if (feedItems.every((item, index) => item.id === orderedFeedItems[index]?.id)) {
    return;
  }

  // Refill the feed-type slots in their new order; leave non-feed items
  // (timeline, lists) at their original positions untouched.
  let feedCursor = 0;
  const nextItems = items.map((item) =>
    item.type === "feed" ? orderedFeedItems[feedCursor++] : item,
  ) as Parameters<typeof agent.overwriteSavedFeeds>[0];

  await agent.overwriteSavedFeeds(nextItems);
}

// Authenticated profile read so viewer-relative state (viewer.following etc.)
// is populated. The public AppView omits viewer state, so write buttons need
// this when signed in. Falls back to the public read when signed out.
export async function getProfileAuthed(actor: string, signal?: AbortSignal): Promise<Profile> {
  const session = await ensureSession();
  if (!session) {
    return getProfile(actor, signal);
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.actor.getProfile(
    { actor },
    signal ? { signal } : undefined,
  );
  return response.data as unknown as Profile;
}

// Authenticated author-feed read so viewer-relative post state (viewer.like,
// viewer.repost) and the author's viewer.following/blocking are populated.
// Falls back to the public read when signed out. Same shape as getAuthorFeed.
export async function getAuthorFeedAuthed(actor: string, cursor?: string, signal?: AbortSignal, filter?: AuthorFeedFilter): Promise<FeedResponse> {
  const session = await ensureSession();
  if (!session) {
    return getAuthorFeed(actor, cursor, signal, filter);
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.feed.getAuthorFeed(
    { actor, limit: 30, ...(filter ? { filter } : {}), ...(cursor ? { cursor } : {}) },
    signal ? { signal } : undefined,
  );
  return {
    feed: (response.data.feed ?? []) as unknown as FeedResponse["feed"],
    cursor: response.data.cursor,
  };
}

// Authenticated post-thread read by AT-URI so the root post and every reply
// carry viewer state (like/repost records) for correct write-button seeding.
// Falls back to the public read when signed out.
export async function getPostThreadByUriAuthed(uri: string, signal?: AbortSignal): Promise<{ thread: ThreadNode }> {
  const session = await ensureSession();
  if (!session) {
    return getPostThreadByUri(uri, signal);
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.feed.getPostThread(
    { uri, depth: 100, parentHeight: 12 },
    signal ? { signal } : undefined,
  );
  return { thread: response.data.thread as unknown as ThreadNode };
}

// Authenticated post-thread read by handle/DID + rkey. Resolves the handle, then
// reads the thread through the session. Falls back to public when signed out.
export async function getPostThreadAuthed(handleOrDid: string, rkey: string, signal?: AbortSignal): Promise<{ thread: ThreadNode }> {
  const session = await ensureSession();
  if (!session) {
    return getPostThread(handleOrDid, rkey, signal);
  }
  const did = await resolveHandle(handleOrDid, signal);
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  return getPostThreadByUriAuthed(uri, signal);
}

// Authenticated post search so result cards carry viewer state. Falls back to
// the public searchPosts (which routes through api.bsky.app) when signed out.
export async function searchPostsAuthed(
  query: string,
  sort: "top" | "latest",
  lang?: string,
  cursor?: string,
  signal?: AbortSignal,
  filters?: import("./api").PostFilters,
): Promise<SearchPostsResponse> {
  const session = await ensureSession();
  if (!session) {
    return searchPosts(query, sort, lang, cursor, signal, filters);
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const options = signal ? { signal } : undefined;
  const page = { limit: 30, ...(cursor ? { cursor } : {}) };
  // Sessions approved before searchPostsV2 was requested keep the old method.
  const response = await agent.app.bsky.feed
    .searchPostsV2(
      {
        ...(query ? { query } : {}),
        ...(filters?.author ? { authors: [filters.author] } : {}),
        ...(filters?.hashtag ? { hashtags: [filters.hashtag] } : {}),
        sort: sort === "latest" ? "recent" : "top", allTime: true, ...(lang ? { languages: [lang] } : {}), ...page,
      },
      options,
    )
    .catch((error: unknown) => {
      if (!/scope/i.test(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
      const q = [filters?.author && `from:${filters.author}`, filters?.hashtag && `#${filters.hashtag}`, query].filter(Boolean).join(" ");
      return agent.app.bsky.feed.searchPosts({ q, sort, ...(lang ? { lang } : {}), ...page }, options);
    });
  return {
    posts: (response.data.posts ?? []) as unknown as SearchPostsResponse["posts"],
    cursor: response.data.cursor,
  };
}

export type SavedDraft = { id: string; text: string; updatedAt: string; hasMedia: boolean };

async function draftsApi() {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to use drafts.");
  }
  const { Agent } = await import("@atproto/api");
  return asAppViewAgent(new Agent(session)).app.bsky.draft;
}

// A session approved before drafts were added cannot call them until it re-consents.
function draftError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return /scope/i.test(detail) ? new Error("Sign in again to approve access to drafts.") : new Error(detail);
}

export async function listDrafts(): Promise<SavedDraft[]> {
  const api = await draftsApi();
  const response = await api.getDrafts({ limit: 50 }).catch((error: unknown) => {
    throw draftError(error);
  });
  return response.data.drafts.map((view) => {
    const posts = view.draft.posts;
    return {
      id: view.id,
      text: posts.map((post) => post.text).join("\n\n"),
      updatedAt: view.updatedAt,
      hasMedia: posts.some((post) => !!(post.embedImages?.length || post.embedVideos?.length || post.embedGallery)),
    };
  });
}

export async function saveDraft(text: string): Promise<void> {
  const api = await draftsApi();
  const posts = splitTextForThread(text).map((part) => ({ text: part }));
  await api.createDraft({ draft: { posts, deviceName: "BigBsky" } }).catch((error: unknown) => {
    throw draftError(error);
  });
}

export async function deleteDraft(id: string): Promise<void> {
  const api = await draftsApi();
  await api.deleteDraft({ id }).catch((error: unknown) => {
    throw draftError(error);
  });
}

// Compare the scope actually granted to the active session against the desired
// OAUTH_SCOPE and return the desired scope tokens that are missing from the
// grant (empty = up to date / signed out). Long-lived refresh tokens keep the
// scope from their original consent, so after we add a scope to the client
// metadata existing users keep the old grant until they re-authorize — this is
// how the app detects that and offers a one-click re-auth. Compared as token
// sets; the stored grant is byte-identical in format to OAUTH_SCOPE (verified),
// so this does not false-positive on ordering/encoding.
//
// Returns `[]` when signed out or fully up to date, and `null` when the grant is
// *indeterminate* — i.e. a session exists but reading its token info failed
// (network/PDS hiccup). `null` must NOT be conflated with `[]`: the users who
// most need a re-auth prompt are exactly the ones whose token read can fail, so
// callers treat `null` conservatively (no false "up to date", no false re-auth).
export async function getMissingScopes(): Promise<string[] | null> {
  const session = await ensureSession();
  if (!session) {
    return [];
  }
  let granted = "";
  try {
    const info = await session.getTokenInfo(false);
    granted = info.scope ?? "";
  } catch {
    return null;
  }
  const { OAUTH_SCOPE } = await import("./scopes");
  const grantedSet = new Set(granted.split(/\s+/).filter(Boolean));
  return OAUTH_SCOPE.split(/\s+/)
    .filter(Boolean)
    .filter((token) => !grantedSet.has(token));
}

export type PostRef = { uri: string; cid: string };
export type ReplyRef = { root: PostRef; parent: PostRef };
// A strong ref to an existing post that a new post quotes (app.bsky.embed.record).
export type QuoteRef = PostRef;
// One composer image: the raw blob to upload plus its alt text (empty allowed).
export type ComposerImage = { file: Blob; alt: string };
export type ComposerPostInput = { text: string; images?: ComposerImage[]; video?: ComposerVideo };

// Bluesky supports up to 10 authored images via app.bsky.embed.gallery. The
// older app.bsky.embed.images embed is still capped at 4 by its lexicon, so
// buildImageEmbed writes images for 1-4 and gallery for 5-10.
export const MAX_POST_IMAGES = 10;

async function getImageAspectRatio(file: Blob): Promise<{ width: number; height: number }> {
  if ("createImageBitmap" in window) {
    const bitmap = await createImageBitmap(file);
    const ratio = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return ratio;
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new globalThis.Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Unable to read image dimensions."));
    };
    image.src = url;
  });
}

// Upload composer images as blobs (scope blob:image/*) and build the appropriate
// Bluesky image embed. Returns undefined when there are no images.
async function buildImageEmbed(
  agent: { uploadBlob: (data: Blob, opts?: { encoding?: string }) => Promise<{ data: { blob: unknown } }> },
  images: ComposerImage[],
): Promise<unknown> {
  if (images.length === 0) {
    return undefined;
  }
  const uploaded: Array<{ alt: string; image: unknown; aspectRatio: { width: number; height: number } }> = [];
  for (const image of images.slice(0, MAX_POST_IMAGES)) {
    const [aspectRatio, response] = await Promise.all([
      getImageAspectRatio(image.file),
      agent.uploadBlob(image.file, {
        encoding: (image.file as File).type || "image/jpeg",
      }),
    ]);
    uploaded.push({ alt: image.alt || "", image: response.data.blob, aspectRatio });
  }
  if (uploaded.length <= 4) {
    return { $type: "app.bsky.embed.images", images: uploaded };
  }
  return {
    $type: "app.bsky.embed.gallery",
    items: uploaded.map((image) => ({
      $type: "app.bsky.embed.gallery#image",
      ...image,
    })),
  };
}

export type ComposerVideo = { file: Blob; alt: string; aspectRatio?: { width: number; height: number } };

// Videos go through Bluesky's processing service, authorised by a short-lived
// token the account's own PDS issues for uploadBlob.
async function buildVideoEmbed(session: OAuthSession, video: ComposerVideo): Promise<unknown> {
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const info = await session.getTokenInfo(false);
  // The composer's preview player normally supplies this.
  const aspectRatio = video.aspectRatio ?? (await getVideoAspectRatio(video.file));
  let token: string;
  try {
    const response = await agent.com.atproto.server.getServiceAuth({
      aud: `did:web:${new URL(info.aud).host}`,
      lxm: "com.atproto.repo.uploadBlob",
      exp: Math.floor(Date.now() / 1000) + 30 * 60,
    });
    token = response.data.token;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw /scope/i.test(detail) ? new Error("Sign in again to approve video uploads.") : error;
  }
  const blob = await uploadVideoBlob(video.file, { did: session.did, token });
  return {
    $type: "app.bsky.embed.video",
    video: blob,
    ...(video.alt ? { alt: video.alt } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
  };
}

// Best effort: a browser that cannot decode the file still lets it upload.
function getVideoAspectRatio(file: Blob): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const element = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (value: { width: number; height: number } | null) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    element.preload = "metadata";
    element.onloadedmetadata = () =>
      finish(element.videoWidth && element.videoHeight ? { width: element.videoWidth, height: element.videoHeight } : null);
    element.onerror = () => finish(null);
    element.src = url;
  });
}

// Publish a single post (optionally a reply, optionally quoting another post,
// optionally with images). Detects rich-text facets (links, @mentions,
// #hashtags) so they render/click correctly, the same way the reader renders
// incoming posts. Uploads any images as blobs first. A quote becomes an
// app.bsky.embed.record embed (or recordWithMedia when the post also carries
// images, matching bsky's ComposerOpts.quote behavior). Writes an
// app.bsky.feed.post record (scope repo:app.bsky.feed.post). Returns the new
// post's uri+cid. Throws if signed out.
export async function publishPost(opts: {
  text: string;
  reply?: ReplyRef;
  quote?: QuoteRef;
  langs?: string[];
  images?: ComposerImage[];
  video?: ComposerVideo;
}): Promise<PostRef> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to post.");
  }
  const { Agent, RichText } = await import("@atproto/api");
  const agent = new Agent(session);
  const richText = new RichText({ text: opts.text });
  await richText.detectFacets(agent);
  // A post carries images or a video, never both.
  const imageEmbed = opts.video ? await buildVideoEmbed(session, opts.video) : await buildImageEmbed(agent as never, opts.images ?? []);
  let embed: unknown = imageEmbed;
  if (opts.quote) {
    const recordEmbed = { $type: "app.bsky.embed.record", record: opts.quote };
    // bsky combines a quote with attached media via recordWithMedia so the reader
    // sees both; the raw record embed alone would drop the images.
    embed = imageEmbed
      ? { $type: "app.bsky.embed.recordWithMedia", record: recordEmbed, media: imageEmbed }
      : recordEmbed;
  }
  const result = await agent.post({
    text: richText.text,
    createdAt: new Date().toISOString(),
    ...(richText.facets ? { facets: richText.facets } : {}),
    ...(opts.reply ? { reply: opts.reply } : {}),
    ...(opts.langs && opts.langs.length > 0 ? { langs: opts.langs } : {}),
    ...(embed ? { embed: embed as never } : {}),
  });
  return { uri: result.uri, cid: result.cid };
}

// Delete one of the signed-in user's own posts by its at:// URI.
export async function deletePost(postUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to delete posts.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  const rkey = postUri.split("/").pop();
  if (!repo || !rkey || !postUri.includes("/app.bsky.feed.post/")) {
    throw new Error("Invalid post record.");
  }
  await agent.com.atproto.repo.deleteRecord({ repo, collection: "app.bsky.feed.post", rkey });
}

// Edit the text of one of the signed-in user's own posts. Bluesky accepts only
// one edit, within a few minutes of posting, from accounts at least a week old.
// Resolves once the AppView shows the new version.
export async function editPost(post: { uri: string; cid: string }, text: string): Promise<PostRef> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to edit posts.");
  }
  const { Agent, RichText } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  const rkey = post.uri.split("/").pop();
  if (!repo || !rkey || !post.uri.startsWith(`at://${repo}/app.bsky.feed.post/`)) {
    throw new Error("Invalid post record.");
  }
  // Check before writing: the PDS would save an edit the AppView then ignores.
  const profile = await agent.app.bsky.actor.getProfile({ actor: repo });
  if (!(Date.now() - Date.parse(profile.data.createdAt ?? "") >= EDIT_MIN_ACCOUNT_AGE_MS)) {
    throw new Error("Accounts must be at least a week old to edit posts.");
  }
  const collection = "app.bsky.feed.post";
  const current = await agent.com.atproto.repo.getRecord({ repo, collection, rkey });
  if (current.data.cid !== post.cid) {
    throw new Error("This post changed since you opened it. Reload and try again.");
  }
  const richText = new RichText({ text });
  await richText.detectFacets(agent);
  const record: Record<string, unknown> = { ...current.data.value, text: richText.text };
  if (richText.facets?.length) {
    record.facets = richText.facets;
  } else {
    delete record.facets;
  }
  const saved = await agent.com.atproto.repo.putRecord({ repo, collection, rkey, record, swapRecord: post.cid });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const view = await agent.app.bsky.feed.getPosts({ uris: [post.uri] });
    if (view.data.posts[0]?.cid === saved.data.cid) {
      return { uri: saved.data.uri, cid: saved.data.cid };
    }
  }
  throw new Error("Your edit was saved, but Bluesky is not showing it yet. It may not have been accepted.");
}

// Publish an ordered thread: each post after the first replies to the previous
// one and shares the first post as the thread root, matching how bsky.app
// composes a multi-post thread. Entries with neither text nor images are
// skipped. Returns the root post's ref. Throws if signed out or nothing to post.
export async function publishThread(posts: ComposerPostInput[], langs?: string[]): Promise<PostRef> {
  const clean = posts
    .map((post) => ({ text: post.text.trim(), images: post.images ?? [], video: post.video }))
    .filter((post) => post.text.length > 0 || post.images.length > 0 || !!post.video);
  if (clean.length === 0) {
    throw new Error("Nothing to post.");
  }
  let root: PostRef | null = null;
  let parent: PostRef | null = null;
  let published = 0;
  for (const post of clean) {
    const reply: ReplyRef | undefined = root && parent ? { root, parent } : undefined;
    let ref: PostRef;
    try {
      ref = await publishPost({ text: post.text, images: post.images, video: post.video, reply, langs });
    } catch (error) {
      // A thread publishes one record at a time and the network can't be rolled
      // back, so a mid-thread failure leaves the earlier posts live. Surface that
      // honestly instead of a bare "couldn't post" — a blind retry would publish
      // a second partial thread. The first post failing is a clean no-op, so let
      // that error through unchanged.
      if (published === 0) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : "unknown error";
      throw new Error(
        `Posted ${published} of ${clean.length} posts before failing (${reason}). ` +
          `The earlier posts are already live — edit or delete them rather than retrying the whole thread.`,
      );
    }
    if (!root) {
      root = ref;
    }
    parent = ref;
    published += 1;
  }
  return root as PostRef;
}

// Follow an account: creates an app.bsky.graph.follow record in the user's
// repo (scope repo:app.bsky.graph.follow). Returns the follow record URI so the
// caller can unfollow later. Throws if signed out.
export async function followAccount(did: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to follow accounts.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const { uri } = await agent.follow(did);
  return uri;
}

// Unfollow an account by deleting the follow record (uri from viewer.following
// or a prior followAccount call). Throws if signed out.
export async function unfollowAccount(followUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage follows.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await agent.deleteFollow(followUri);
}

// Like a post: creates an app.bsky.feed.like record (scope
// repo:app.bsky.feed.like). Needs the post's uri and cid. Returns the like
// record URI for later unliking. Throws if signed out.
export async function likePost(uri: string, cid: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to like posts.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const { uri: likeUri } = await agent.like(uri, cid);
  return likeUri;
}

// Unlike a post by deleting the like record (uri from viewer.like or a prior
// likePost call). Throws if signed out.
export async function unlikePost(likeUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage likes.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await agent.deleteLike(likeUri);
}

// Save (bookmark) a post using Bluesky's native bookmarks. Bookmarks are stored
// privately by the AppView (not as a repo record), so this is an AppView call —
// no record URI comes back. Needs the post's uri and cid. Throws if signed out.
export async function bookmarkPost(uri: string, cid: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to bookmark posts.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await asAppViewAgent(agent).app.bsky.bookmark.createBookmark({ uri, cid });
  if (!(await readPostBookmarked(agent, uri))) {
    throw new Error("Bluesky did not confirm this bookmark. Try again in a moment.");
  }
}

// Remove a native bookmark. deleteBookmark takes the POST uri (there is no
// separate bookmark-record uri). Throws if signed out.
export async function unbookmarkPost(uri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage bookmarks.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await asAppViewAgent(agent).app.bsky.bookmark.deleteBookmark({ uri });
  if (await readPostBookmarked(agent, uri)) {
    throw new Error("Bluesky did not remove this bookmark. Try again in a moment.");
  }
}

// List the signed-in user's native bookmarks. The bookmark view embeds the
// full post, so we map each present postView into a feed item — no second
// fetch. Blocked/not-found bookmarked posts are skipped. Returns empty when
// signed out.
export async function getBookmarks(cursor?: string, signal?: AbortSignal): Promise<FeedResponse> {
  const session = await ensureSession();
  if (!session) {
    return { feed: [] };
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await asAppViewAgent(agent).app.bsky.bookmark.getBookmarks(
    { limit: 50, ...(cursor ? { cursor } : {}) },
    signal ? { signal } : undefined,
  );
  const feed = (response.data.bookmarks ?? [])
    .filter((bookmark) => bookmark.item?.$type === "app.bsky.feed.defs#postView")
    .map((bookmark) => ({ post: bookmark.item })) as unknown as FeedResponse["feed"];
  return { feed, cursor: response.data.cursor };
}

// Block an account: creates an app.bsky.graph.block record in the user's repo
// (scope repo:app.bsky.graph.block). The @atproto Agent has no block() shortcut
// like follow()/like(), so write the record directly via createRecord. Returns
// the block record URI so the caller can unblock later. Throws if signed out.
export async function blockAccount(did: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to block accounts.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  if (!repo) {
    throw new Error("No active account.");
  }
  const { data } = await agent.com.atproto.repo.createRecord({
    repo,
    collection: "app.bsky.graph.block",
    record: {
      $type: "app.bsky.graph.block",
      subject: did,
      createdAt: new Date().toISOString(),
    },
  });
  return data.uri;
}

// Unblock an account by deleting the block record (uri from viewer.blocking or a
// prior blockAccount call). Throws if signed out.
export async function unblockAccount(blockUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage blocks.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  if (!repo) {
    throw new Error("No active account.");
  }
  // Block URIs look like at://<did>/app.bsky.graph.block/<rkey>.
  const rkey = blockUri.split("/").pop();
  if (!rkey) {
    throw new Error("Invalid block record.");
  }
  await agent.com.atproto.repo.deleteRecord({
    repo,
    collection: "app.bsky.graph.block",
    rkey,
  });
}

// --- Moderation / block-list curation ---
// Scopes repo:app.bsky.graph.list / .listitem / .listblock are all granted.
// app.bsky.graph.muteActorList / unmuteActorList are also in scope (see
// public/oauth-client-metadata.json) and muteList/unmuteList are implemented
// below; this section just covers block-list (listblock) subscription.

// Create a moderation list (the kind used for block/mute lists). Returns the
// new list's at:// uri. Throws if signed out.
export async function createModList(name: string, description?: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to create a list.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  if (!repo) {
    throw new Error("No active account.");
  }
  const { data } = await agent.com.atproto.repo.createRecord({
    repo,
    collection: "app.bsky.graph.list",
    record: {
      $type: "app.bsky.graph.list",
      purpose: "app.bsky.graph.defs#modlist",
      name: name.trim(),
      ...(description?.trim() ? { description: description.trim() } : {}),
      createdAt: new Date().toISOString(),
    },
  });
  return data.uri;
}

// Delete a list the user owns (and implicitly its membership). Throws if signed
// out. listUri is at://<did>/app.bsky.graph.list/<rkey>.
export async function deleteModList(listUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage lists.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  const rkey = listUri.split("/").pop();
  if (!repo || !rkey) {
    throw new Error("Invalid list.");
  }
  await agent.com.atproto.repo.deleteRecord({ repo, collection: "app.bsky.graph.list", rkey });
}

// Add an account to a list the user owns. Accepts a handle or DID (handles are
// resolved first). Returns the listitem record uri (needed to remove the member
// later). Throws if signed out or the handle can't be resolved.
export async function addAccountToList(listUri: string, handleOrDid: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage lists.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  if (!repo) {
    throw new Error("No active account.");
  }
  const did = await resolveHandle(handleOrDid.trim().replace(/^@/, ""));
  const { data } = await agent.com.atproto.repo.createRecord({
    repo,
    collection: "app.bsky.graph.listitem",
    record: {
      $type: "app.bsky.graph.listitem",
      subject: did,
      list: listUri,
      createdAt: new Date().toISOString(),
    },
  });
  return data.uri;
}

// Remove a list member by deleting its listitem record (uri from getListMembers
// or a prior addAccountToList call). Throws if signed out.
export async function removeListItem(listItemUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage lists.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  const rkey = listItemUri.split("/").pop();
  if (!repo || !rkey) {
    throw new Error("Invalid list item.");
  }
  await agent.com.atproto.repo.deleteRecord({ repo, collection: "app.bsky.graph.listitem", rkey });
}

export type ListMember = { listItemUri: string; subject: Profile };

// Read a list with its members. Each member carries the listitem record uri so
// the caller can remove it. Routes through the session so viewer state is set.
export async function getListMembers(listUri: string): Promise<{ list: ListView; members: ListMember[] }> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to view list members.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.graph.getList({ list: listUri, limit: 100 });
  const list = response.data.list as unknown as ListView;
  const members = (response.data.items ?? []).map((item) => ({
    listItemUri: item.uri,
    subject: item.subject as unknown as Profile,
  }));
  return { list, members };
}

// Subscribe to a list as a block list: creates an app.bsky.graph.listblock
// record. Returns its uri (needed to unsubscribe). Throws if signed out.
export async function subscribeBlockList(listUri: string): Promise<string> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to subscribe to lists.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  if (!repo) {
    throw new Error("No active account.");
  }
  const { data } = await agent.com.atproto.repo.createRecord({
    repo,
    collection: "app.bsky.graph.listblock",
    record: {
      $type: "app.bsky.graph.listblock",
      subject: listUri,
      createdAt: new Date().toISOString(),
    },
  });
  return data.uri;
}

// Unsubscribe from a block list by deleting its listblock record (uri from
// list viewer.blocked or a prior subscribeBlockList call). Throws if signed out.
export async function unsubscribeBlockList(listblockUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage list subscriptions.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const repo = agent.did;
  const rkey = listblockUri.split("/").pop();
  if (!repo || !rkey) {
    throw new Error("Invalid list subscription.");
  }
  await agent.com.atproto.repo.deleteRecord({ repo, collection: "app.bsky.graph.listblock", rkey });
}

// Subscribe to a list as a MUTE list (app.bsky.graph.muteActorList — an AppView
// procedure, not a repo record, so there is nothing to delete; unsubscribe is
// unmuteActorList below). Needs the muteActorList scope. Throws if signed out.
export async function muteList(listUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to mute lists.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await agent.app.bsky.graph.muteActorList({ list: listUri });
}

export async function unmuteList(listUri: string): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    throw new Error("Sign in to manage list mutes.");
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await agent.app.bsky.graph.unmuteActorList({ list: listUri });
}

// --- Notifications (AppView reads; scopes notification.listNotifications /
// getUnreadCount / updateSeen) ---

export type NotificationItem = {
  uri: string;
  cid: string;
  author: Profile;
  reason: string; // like | repost | follow | mention | reply | quote | starterpack-joined | ...
  reasonSubject?: string; // at-uri of the subject post for like/repost
  record?: { text?: string; createdAt?: string };
  isRead: boolean;
  indexedAt: string;
};

export type NotificationsPage = { notifications: NotificationItem[]; cursor?: string; seenAt?: string };

// Fetch a page of the signed-in user's notifications. Returns an empty page when
// signed out. Routed through the user's session/AppView.
export async function getViewerPeople(actor: string | null, cursor?: string, signal?: AbortSignal) {
  const session = await ensureSession();
  if (!session) throw new Error("Sign in to see these accounts.");
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const params = { limit: 50, ...(cursor ? { cursor } : {}) };
  if (actor) {
    const { data } = await agent.app.bsky.graph.getKnownFollowers({ ...params, actor }, { signal });
    return { items: data.followers as Profile[], cursor: data.cursor };
  }
  const { data } = await agent.app.bsky.notification.listActivitySubscriptions(params, { signal });
  return { items: data.subscriptions as Profile[], cursor: data.cursor };
}

export async function getNotifications(cursor?: string): Promise<NotificationsPage> {
  const session = await ensureSession();
  if (!session) {
    return { notifications: [] };
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  const response = await agent.app.bsky.notification.listNotifications({
    limit: 40,
    ...(cursor ? { cursor } : {}),
  });
  return {
    notifications: (response.data.notifications ?? []) as unknown as NotificationItem[],
    cursor: response.data.cursor,
    seenAt: response.data.seenAt,
  };
}

// Number of unread notifications, for a badge. 0 when signed out / on error.
export async function getUnreadNotificationCount(): Promise<number> {
  const session = await ensureSession();
  if (!session) {
    return 0;
  }
  try {
    const { Agent } = await import("@atproto/api");
    const agent = new Agent(session);
    const response = await agent.app.bsky.notification.getUnreadCount();
    return response.data.count ?? 0;
  } catch {
    return 0;
  }
}

// Mark notifications seen as of now, so the unread count resets. No-op signed out.
export async function markNotificationsSeen(): Promise<void> {
  const session = await ensureSession();
  if (!session) {
    return;
  }
  const { Agent } = await import("@atproto/api");
  const agent = new Agent(session);
  await agent.app.bsky.notification.updateSeen({ seenAt: new Date().toISOString() });
}

export type ClearOAuthSessionResult = { outcome: "cleared" } | { outcome: "blocked" };

export async function clearOAuthSessionStorage(): Promise<ClearOAuthSessionResult> {
  if (!("indexedDB" in window)) {
    // No IndexedDB means no OAuth store to linger on disk.
    return { outcome: "cleared" };
  }

  return await new Promise<ClearOAuthSessionResult>((resolve) => {
    let settled = false;
    const done = (outcome: ClearOAuthSessionResult["outcome"]) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ outcome });
    };
    const request = indexedDB.deleteDatabase(oauthDatabaseName);
    request.onsuccess = () => done("cleared");
    request.onerror = () => done("blocked");
    // Do NOT resolve on `blocked`: the delete is still pending and the database
    // is still present (another connection is holding it open). Resolving here
    // would report success while a signed-out OAuth session lingers on disk,
    // letting a later init() resurrect it. Keep waiting — once the blocking
    // connection closes, `onsuccess` fires — but guard against a wedged handle
    // with a timeout fallback so sign-out can't hang forever. In practice
    // callers dispose (close) the client first, so `blocked` should not fire.
    request.onblocked = () => {
      window.setTimeout(() => done("blocked"), 3000);
    };
  });
}

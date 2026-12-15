import { beforeEach, expect, it, vi } from "vitest";
import { followFeed, getSubscribedFeeds, initAuthSession, startSignIn } from "./auth";
import { signInOptions, subscriptionUri } from "./lib/feedSubscription";

const uri = "at://did:plc:y7crv2yh74s7qhmtx3mvbgv5/app.bsky.feed.generator/art-new";
const did = "did:plc:test";
const { init, signIn, addSavedFeeds, getPreferences, getFeedGenerators } = vi.hoisted(() => ({
  init: vi.fn(), signIn: vi.fn(), addSavedFeeds: vi.fn(), getPreferences: vi.fn(), getFeedGenerators: vi.fn(),
}));

vi.mock("@atproto/oauth-client-browser", () => ({
  buildLoopbackClientId: () => "http://localhost",
  BrowserOAuthClient: { load: () => ({ init, signIn }) },
}));
vi.mock("@atproto/api", () => ({
  Agent: class {
    accountDid = "did:plc:test";
    app = { bsky: { actor: { getPreferences }, feed: { getFeedGenerators } } };
    addSavedFeeds = addSavedFeeds;
    getProfile = async () => ({ data: {} });
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  history.replaceState({}, "", "/oauth/callback#state=opaque&code=code");
  getPreferences.mockResolvedValue({ data: { preferences: [] } });
  getFeedGenerators.mockResolvedValue({ data: { feeds: [{ uri, displayName: "Art" }] } });
  init.mockResolvedValue({ session: {}, state: signInOptions(uri).state });
});

it.each([false, true])("returns the selected feed and pins it after OAuth (create=%s)", async (create) => {
  await startSignIn("https://bsky.social", uri, create);
  const options = signIn.mock.calls[0][1];
  expect(options.prompt).toBe(create ? "create" : undefined);
  init.mockResolvedValue({ session: {}, state: options.state });
  const result = await initAuthSession();
  expect(result.subscribe).toBe(uri);
  expect(addSavedFeeds).not.toHaveBeenCalled();
  const feeds = await getSubscribedFeeds({ uri: result.subscribe!, did: result.session!.did });
  expect(addSavedFeeds).toHaveBeenCalledExactlyOnceWith([{ type: "feed", value: uri, pinned: true }]);
  expect(feeds).toMatchObject([{ uri, pinned: true }]);
});

it("leaves a previously saved unpinned feed alone", async () => {
  await initAuthSession();
  getPreferences.mockResolvedValue({ data: { preferences: [{
    $type: "app.bsky.actor.defs#savedFeedsPrefV2", items: [{ type: "feed", value: uri, pinned: false }],
  }] } });
  expect(await getSubscribedFeeds({ uri, did })).toMatchObject([{ uri, pinned: false }]);
  expect(addSavedFeeds).not.toHaveBeenCalled();
});

it("does not subscribe on session restore, ordinary sign-in or invalid state", async () => {
  init.mockResolvedValue({ session: {} });
  expect((await initAuthSession()).subscribe).toBeUndefined();
  for (const state of [signInOptions().state, "{", null, JSON.stringify({ subscribe: uri, started: 0 })]) {
    expect(subscriptionUri(state)).toBeUndefined();
  }
  expect(() => signInOptions(uri.replace("feed.generator", "graph.list"))).toThrow();
  expect(addSavedFeeds).not.toHaveBeenCalled();
});

it("stops on a changed account or a failed preferences read", async () => {
  await initAuthSession();
  await expect(getSubscribedFeeds({ uri, did: "did:plc:other" })).rejects.toThrow();
  getPreferences.mockRejectedValue(new Error("offline"));
  await expect(getSubscribedFeeds({ uri, did })).rejects.toThrow("offline");
  expect(addSavedFeeds).not.toHaveBeenCalled();
});

it("checks saved feeds again on a manual retry after an ambiguous write failure", async () => {
  await initAuthSession();
  addSavedFeeds.mockRejectedValueOnce(new Error("timeout"));
  await expect(getSubscribedFeeds({ uri, did })).rejects.toThrow("timeout");
  getPreferences.mockResolvedValue({ data: { preferences: [{
    $type: "app.bsky.actor.defs#savedFeedsPref", saved: [uri], pinned: [uri],
  }] } });
  await followFeed(uri, did);
  expect(addSavedFeeds).toHaveBeenCalledTimes(1);
});

it("keeps the subscription when metadata fails after the write", async () => {
  await initAuthSession();
  getFeedGenerators.mockRejectedValue(new Error("offline"));
  expect(await getSubscribedFeeds({ uri, did })).toMatchObject([{ uri, pinned: true }]);
});

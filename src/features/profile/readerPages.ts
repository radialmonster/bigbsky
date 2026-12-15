import {
  getActorPacks, getConnections, getLikes, getMembers, getPack, getQuotes, getRepostedBy, resolveHandle,
  type FeedPost, type Profile, type StarterPack,
} from "../../api";
import { getViewerPeople, searchPostsAuthed } from "../../auth";
import type { ReaderPage } from "../../router";

export type ReaderItem = Profile | FeedPost | StarterPack;

export async function resolvePackCode(code: string, signal?: AbortSignal) {
  const response = await fetch("https://go.bsky.app/" + encodeURIComponent(code), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) throw new Error("This starter pack link could not be resolved.");
  const { url } = await response.json();
  const match = typeof url === "string" && url.match(/^https:\/\/bsky\.app\/(?:start|starter-pack)\/([^/?#]+)\/([\w.~-]+)(?:[/?#]|$)/);
  if (!match) throw new Error("This link does not point to a Bluesky starter pack.");
  return { actor: decodeURIComponent(match[1]), key: match[2] };
}

export async function loadReaderPage(
  page: ReaderPage, term: string, sort: "top" | "latest", cursor?: string, signal?: AbortSignal,
): Promise<{ items: ReaderItem[]; cursor?: string }> {
  switch (page.kind) {
    case "followers":
    case "follows":
      return getConnections(page.actor, page.kind, cursor, signal);
    case "activity":
    case "known-followers":
      return getViewerPeople(page.kind === "activity" ? null : page.actor, cursor, signal);
    case "topic":
    case "hashtag":
    case "author-search": {
      const filters = page.kind === "author-search" ? { author: page.actor }
        : page.kind === "hashtag" ? { hashtag: term.replace(/^#/, "") } : undefined;
      const data = await searchPostsAuthed(page.kind === "hashtag" ? "" : term, sort, undefined, cursor, signal, filters);
      return { items: data.posts, cursor: data.cursor };
    }
    case "packs": {
      const data = await getActorPacks(page.actor, cursor, signal);
      return { items: data.starterPacks, cursor: data.cursor };
    }
    case "short-pack":
    case "pack": {
      const { actor, key } = page.kind === "short-pack" ? await resolvePackCode(page.code, signal) : page;
      const did = await resolveHandle(actor, signal);
      const { starterPack } = await getPack(`at://${did}/app.bsky.graph.starterpack/${key}`, signal);
      return { items: [starterPack] };
    }
    default: {
      const did = await resolveHandle(page.actor, signal);
      const uri = page.kind === "labeler-likes" ? `at://${did}/app.bsky.labeler.service/self`
        : page.kind === "feed-likes" ? `at://${did}/app.bsky.feed.generator/${page.key}`
        : `at://${did}/app.bsky.feed.post/${"key" in page ? page.key : ""}`;
      if (page.kind === "quotes") {
        const data = await getQuotes(uri, 30, signal, cursor);
        return { items: data.posts, cursor: data.cursor };
      }
      if (page.kind === "reposted-by") {
        const data = await getRepostedBy(uri, 50, signal, cursor);
        return { items: data.repostedBy, cursor: data.cursor };
      }
      const data = await getLikes(uri, 50, signal, cursor);
      return { items: data.likes.map((like) => like.actor), cursor: data.cursor };
    }
  }
}

export async function loadPackMembers(pack: StarterPack, cursor?: string, signal?: AbortSignal) {
  const data = pack.list ? await getMembers(pack.list.uri, cursor, signal) : { items: pack.listItemsSample ?? [], cursor: undefined };
  return { items: data.items.map((item) => item.subject), cursor: data.cursor };
}

import { useCallback, useState, type ComponentProps, type RefObject } from "react";
import type { Profile, StarterPack } from "../../api";
import { readerTitles, type ReaderPage } from "../../router";
import { profilePath } from "../../lib/url";
import { AuthorName } from "../common/AuthorName";
import { Avatar } from "../common/Avatar";
import { ReaderLink } from "../common/ReaderLink";
import { EmptyState, ErrorState, LoadingState } from "../common/State";
import { useCursorPaged } from "../common/useCursorPaged";
import { AutoLoadMoreButton } from "../feed/AutoLoadMoreButton";
import { VirtualPostList } from "../feed/VirtualPostList";
import { loadPackMembers, loadReaderPage, type ReaderItem } from "./readerPages";

function Person({ person }: { person: Profile }) {
  return (
    <ReaderLink className="profile-result-card" href={profilePath(person)}>
      <Avatar profile={person} />
      <span>
        <strong><AuthorName profile={person} /></strong>
        <small>@{person.handle}</small>
        {person.description && <em>{person.description}</em>}
      </span>
    </ReaderLink>
  );
}

function PackDetails({ pack }: { pack: StarterPack }) {
  const load = useCallback((cursor?: string, signal?: AbortSignal) => loadPackMembers(pack, cursor, signal), [pack]);
  const { state, loadMore, reset } = useCursorPaged(load);
  return (
    <>
      <section className="surface-placeholder">
        <h2>{pack.record.name}</h2>
        <p><ReaderLink className="post-link" href={profilePath(pack.creator)}>By @{pack.creator.handle}</ReaderLink></p>
        {pack.record.description && <p>{pack.record.description}</p>}
        {pack.list && <ReaderLink className="surface-action" href={"/feed/" + encodeURIComponent(pack.list.uri)}>Read list feed</ReaderLink>}
      </section>
      {!!pack.feeds?.length && <section className="discover-feeds-grid">
        {pack.feeds.map((feed) => <ReaderLink className="feed-result-card" key={feed.uri} href={"/feed/" + encodeURIComponent(feed.uri)}>
          <strong>{feed.displayName}</strong><small>Feed by @{feed.creator.handle}</small>
        </ReaderLink>)}
      </section>}
      <h3>Accounts {pack.list?.listItemCount ?? ""}</h3>
      {state.status === "loading" && <LoadingState label="Loading accounts" />}
      {state.error && <><ErrorState message={state.error} /><button className="surface-action" onClick={reset}>Retry</button></>}
      {state.status === "ready" && !state.items.length && <EmptyState title="No accounts" message="This pack has no visible members." />}
      <div className="reader-people">{state.items.map((person) => <Person key={person.did} person={person} />)}</div>
      {state.cursor && <AutoLoadMoreButton label="More accounts" onLoadMore={loadMore} error={state.loadMoreError} />}
    </>
  );
}

type Props = Pick<ComponentProps<typeof VirtualPostList>,
  "onOpenImage" | "onOpenPost" | "onOpenProfile" | "onToggleListPost" | "localLists" | "currentDid"> & {
    page: ReaderPage;
    containerRef: RefObject<HTMLDivElement | null>;
    reauthorize: () => void;
  };

export function ReaderSurface({ page, containerRef, reauthorize, ...handlers }: Props) {
  const [term, setTerm] = useState("term" in page ? page.term : "");
  const [sort, setSort] = useState<"top" | "latest">("top");
  const personal = page.kind === "activity" || page.kind === "known-followers";
  const load = useCallback((cursor?: string, signal?: AbortSignal) =>
    loadReaderPage(page, term, sort, cursor, signal), [page, term, sort]);
  const { state, loadMore, reset } = useCursorPaged<ReaderItem>(load);
  const needsPermission = personal && !!handlers.currentDid && /missing required scope/i.test(state.error ?? "");
  const posts = state.items.flatMap((item) => "author" in item ? [{ post: item }] : []);
  const actor = "actor" in page ? "/profile/" + encodeURIComponent(page.actor) : "";
  const source = page.kind === "feed-likes" ? actor + "/feed/" + page.key
    : page.kind === "liked-by" || page.kind === "reposted-by" || page.kind === "quotes" ? actor + "/post/" + page.key : actor;
  const more = state.cursor && <AutoLoadMoreButton label="Load more" onLoadMore={loadMore} error={state.loadMoreError} />;
  return (
    <div className="timeline comfortable" ref={containerRef}>
      <section className="reader-tools">
        {"actor" in page && <ReaderLink className="post-link" href={source}>
          {source === actor ? page.actor : page.kind === "feed-likes" ? "View feed" : "View original post"}
        </ReaderLink>}
        {page.kind === "activity" && <ReaderLink className="post-link" href="/notifications">Notifications</ReaderLink>}
        {page.kind === "author-search" && <form className="search-box" onSubmit={(event) => {
          event.preventDefault();
          const q = String(new FormData(event.currentTarget).get("q") || "").trim();
          history.replaceState(null, "", location.pathname + (q ? "?q=" + encodeURIComponent(q) : ""));
          setTerm(q);
        }}>
          <input name="q" aria-label="Search this profile" placeholder="Search this profile" defaultValue={term} />
          <button type="submit" className="surface-action">Search</button>
        </form>}
        {(page.kind === "topic" || page.kind === "hashtag") && <h2>{page.kind === "hashtag" ? "#" + term.replace(/^#/, "") : term}</h2>}
        {"term" in page && <div className="segmented">
          {(["top", "latest"] as const).map((value) => <button key={value} aria-pressed={sort === value}
            className={sort === value ? "selected" : ""} onClick={() => setSort(value)}>{value === "top" ? "Top" : "Latest"}</button>)}
        </div>}
      </section>
      {state.status === "loading" && <LoadingState label={"Loading " + readerTitles[page.kind]} />}
      {state.error && <div className="surface-retry">
        {personal && !handlers.currentDid
          ? <EmptyState title="Sign in to see these accounts" message="This list is specific to your Bluesky account." />
          : needsPermission
            ? <EmptyState title="Permission needed" message={page.kind === "activity"
              ? "Allow BigBsky to see which accounts you’ve turned on notifications for."
              : "Allow BigBsky to see which accounts you follow also follow this person."} />
            : <><ErrorState message={state.error} /><button className="surface-action" onClick={reset}>Retry</button></>}
        {needsPermission && <button className="surface-action" onClick={reauthorize}>Update permissions</button>}
        {personal && !handlers.currentDid && <ReaderLink className="surface-action" href="/profile">Sign in</ReaderLink>}
        <a className="surface-action" href={"https://bsky.app" + location.pathname + location.search} target="_blank" rel="noreferrer">Open on Bluesky</a>
      </div>}
      {state.status === "ready" && !state.items.length && (
        page.kind === "activity"
          ? <EmptyState title="No activity subscriptions" message="Accounts you turn on post notifications for will appear here." />
          : page.kind === "known-followers"
            ? <EmptyState title="No followers you know" message="Nobody you follow currently follows this account." />
            : <EmptyState title="No results" message="There’s nothing to show here yet." />
      )}
      {posts.length > 0 ? <VirtualPostList {...handlers} containerRef={containerRef} density="comfortable"
        items={posts} onRenderedRowsChange={() => {}}>{more}</VirtualPostList> : <>
        <div className={page.kind === "pack" || page.kind === "short-pack" ? "search-results-list" : "reader-people"}>
          {state.items.map((item) => {
            if ("did" in item) return <Person key={item.did} person={item} />;
            if (!("creator" in item)) return null;
            return page.kind === "packs"
              ? <ReaderLink className="feed-result-card" key={item.uri} href={`/starter-pack/${item.creator.handle}/${item.uri.split("/").pop()}`}>
                  <strong>{item.record.name}</strong><small>{item.record.description || item.creator.handle}</small>
                </ReaderLink>
              : <PackDetails key={item.uri} pack={item} />;
          })}
        </div>
        {more}
      </>}
    </div>
  );
}

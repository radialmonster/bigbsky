import { useState } from "react";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { getPostThreadByUriAuthed } from "../../auth";
import { appendMissingPosts } from "../../lib/loaders";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedItem, FeedPost, Profile } from "../../api";
import { DensityContext } from "../post/PostCardContexts";
import { ShowMediaContext, ShowNsfwContext } from "../common/useMediaReveal";
import { MeasuredPostRow, VirtualPostList } from "./VirtualPostList";

vi.mock("../../auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../auth")>(),
  getPostThreadByUriAuthed: vi.fn(),
}));

const author = (): Profile => ({
  did: "did:plc:author",
  handle: "author.bsky.social",
  displayName: "Author",
  labels: [],
});

const makePost = (uri: string): FeedPost => ({
  uri,
  cid: `cid-${uri}`,
  author: author(),
  record: { text: "hello", createdAt: "2026-01-01T00:00:00.000Z" },
});

const makeItems = (count: number): FeedItem[] =>
  Array.from({ length: count }, (_, index) => ({ post: makePost(`at://did:plc:author/app.bsky.feed.post/${index}`) }));

const renderList = (items: FeedItem[], onRenderedRowsChange = vi.fn(), showMedia = true) => {
  const scrollContainer = document.createElement("div");
  const containerRef = { current: scrollContainer };
  const view = render(
    <ShowNsfwContext.Provider value={false}>
      <ShowMediaContext.Provider value={showMedia}>
        <DensityContext.Provider value="compact">
          <VirtualPostList
            containerRef={containerRef as React.RefObject<HTMLDivElement | null>}
            density="compact"
            items={items}
            localLists={[]}
            onOpenImage={vi.fn()}
            onOpenPost={vi.fn()}
            onOpenProfile={vi.fn()}
            onToggleListPost={vi.fn()}
            onRenderedRowsChange={onRenderedRowsChange}
          />
        </DensityContext.Provider>
      </ShowMediaContext.Provider>
    </ShowNsfwContext.Provider>,
  );
  return { ...view, scrollContainer, containerRef, onRenderedRowsChange };
};

// jsdom reports 0 for unstyled row heights, which would collapse the list's
// total height and hide the spacers. Give virtual rows a real measured height
// so the spacer / not-mounting-every-row behavior is observable.
const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this instanceof HTMLElement && this.classList?.contains("virtual-row")) {
      return { width: 640, height: 200, top: 0, left: 0, right: 640, bottom: 200, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    }
    return originalGetBoundingClientRect.call(this);
  };
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

function HomeList({ initial }: { initial: FeedItem[] }) {
  const [items, setItems] = useState(initial);
  return (
    <VirtualPostList
      containerRef={{ current: null }}
      density="comfortable"
      items={items}
      localLists={[]}
      onThreadParts={(_, parts) => setItems((current) => appendMissingPosts(current, parts))}
      onOpenImage={vi.fn()}
      onOpenPost={vi.fn()}
      onOpenProfile={vi.fn()}
      onToggleListPost={vi.fn()}
      onRenderedRowsChange={vi.fn()}
    />
  );
}

describe("Feed thread completion", () => {
  const lookup = vi.mocked(getPostThreadByUriAuthed);
  beforeEach(() => { lookup.mockReset(); });

  it("renders immediately, then fills in an unnumbered thread without duplicating a supplied part or another author's reply", async () => {
    const [root, second, third, other] = makeItems(4);
    root.post.replyCount = 2;
    second.post.replyCount = 1;
    second.post.record.reply = { root: { uri: root.post.uri }, parent: { uri: root.post.uri } };
    third.post.record.reply = { root: { uri: root.post.uri }, parent: { uri: second.post.uri } };
    third.post.record.text = "last part";
    other.post.author.did = "did:plc:someoneelse";
    other.post.record.reply = second.post.record.reply;
    other.post.record.text = "unrelated reply";
    lookup.mockResolvedValue({ thread: { ...root, replies: [other, { ...second, replies: [third] }] } });
    const view = render(<HomeList initial={[second, root]} />);
    const row = view.container.querySelector(".virtual-row");
    expect(view.getByText("2 post thread")).toBeTruthy();
    expect(await view.findByText("3 post thread")).toBeTruthy();
    expect(view.getByText("last part")).toBeTruthy();
    expect(view.queryByText("unrelated reply")).toBeNull();
    expect(view.container.querySelectorAll(".virtual-row")).toHaveLength(1);
    expect(view.container.querySelector(".virtual-row")).toBe(row);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(appendMissingPosts([root, second, third], [second, third])).toHaveLength(3);
  });

  it("checks a lone root but skips offscreen posts and roots without replies", async () => {
    const items = makeItems(100);
    items[0].post.replyCount = 1;
    items[99].post.replyCount = 2;
    const part = makePost("at://did:plc:author/app.bsky.feed.post/extra");
    part.record.reply = { root: { uri: items[0].post.uri }, parent: { uri: items[0].post.uri } };
    lookup.mockResolvedValue({ thread: { ...items[0], replies: [{ post: part }] } });
    const view = render(<HomeList initial={items} />);
    expect(view.queryByText("2 post thread")).toBeNull();
    expect(await view.findByText("2 post thread")).toBeTruthy();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(items[0].post.uri, expect.any(AbortSignal));
  });

  it("keeps the original card if a thread lookup fails", async () => {
    const items = makeItems(1);
    items[0].post.record.text = "start 1/3";
    lookup.mockRejectedValue(new Error("offline"));
    const view = render(<HomeList initial={items} />);
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    expect(view.getByText("start 1/3")).toBeTruthy();
  });
});

describe("VirtualPostList", () => {
  it("reserves extra space only for unseen media that will be displayed", () => {
    const items = makeItems(60);
    const spacer = (show: boolean) => {
      const view = renderList(items, vi.fn(), show);
      const height = parseFloat(view.container.querySelector<HTMLElement>(".virtual-spacer")!.style.height);
      view.unmount();
      return height;
    };
    const baseline = spacer(true);
    items[59].post.embed = { images: [{ thumb: "photo.jpg" }] };
    expect(spacer(false)).toBe(baseline);
    expect(spacer(true)).toBe(baseline + 540 - 112);
    items[59].post.embed = { images: [null] };
    expect(spacer(true)).toBe(baseline);
  });

  it("exposes loaded and rendered row counts on the list root", () => {
    const items = makeItems(5);
    const { container } = renderList(items);
    const list = container.querySelector(".virtual-list") as HTMLElement;
    expect(list).toBeTruthy();
    expect(list.getAttribute("data-total-rows")).toBe("5");
    const rendered = Number(list.getAttribute("data-rendered-rows"));
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThanOrEqual(5);
  });

  it("windows a document-scrolling phone feed even when the timeline is the full list height", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("scrollTo", vi.fn());
    try {
      const { container, scrollContainer } = renderList(makeItems(1000));
      Object.defineProperty(scrollContainer, "clientHeight", { value: 200000 });
      const list = container.querySelector<HTMLElement>(".virtual-list")!;
      let top = 120;
      list.getBoundingClientRect = () => ({ top } as DOMRect);
      fireEvent.resize(window);
      expect(list.querySelectorAll(".virtual-row").length).toBeLessThan(30);
      top = -90000;
      fireEvent.scroll(window);
      await waitFor(() => expect(list.querySelector(".virtual-row")?.getAttribute("data-post-uri")).not.toContain("/0"));
      expect(list.querySelectorAll(".virtual-row").length).toBeGreaterThan(0);
      expect(list.querySelectorAll(".virtual-row").length).toBeLessThan(30);
      top = 120;
      fireEvent.scroll(window);
      await waitFor(() => expect(list.querySelector(".virtual-row")?.getAttribute("data-post-uri")).toContain("/0"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports the rendered row count to the development inspector", () => {
    const { onRenderedRowsChange } = renderList(makeItems(5));
    expect(onRenderedRowsChange.mock.calls.length).toBeGreaterThan(0);
    expect(onRenderedRowsChange.mock.calls[0][0]).toBeGreaterThan(0);
  });

  it("mounts only a window of rows and renders a bottom spacer instead of the whole feed", async () => {
    const items = makeItems(30);
    const { container } = renderList(items);
    const list = container.querySelector(".virtual-list") as HTMLElement;
    const rendered = Number(list.getAttribute("data-rendered-rows"));
    expect(rendered).toBeLessThan(30);
    const rows = container.querySelectorAll(".virtual-row");
    expect(rows.length).toBe(rendered);
    await waitFor(() => {
      const spacers = container.querySelectorAll(".virtual-spacer");
      expect(spacers.length).toBeGreaterThan(0);
      expect((spacers[spacers.length - 1] as HTMLElement).style.height).not.toBe("0px");
    });
  });
});

describe("MeasuredPostRow", () => {
  it("wraps rows in a per-row error boundary so one bad record degrades a single row", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const Boom = () => {
      throw new Error("boom");
    };
    const { container } = render(
      <MeasuredPostRow post={makePost("at://did:plc:author/app.bsky.feed.post/boom")} rowKey="k" onMeasured={vi.fn()}>
        <Boom />
      </MeasuredPostRow>,
    );
    const row = container.querySelector(".virtual-row") as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.getAttribute("data-post-uri")).toBe("at://did:plc:author/app.bsky.feed.post/boom");
    const fallback = container.querySelector(".post-row-error") as HTMLElement;
    expect(fallback).toBeTruthy();
    expect(fallback.textContent).toContain("This post couldn");
    consoleError.mockRestore();
  });
});

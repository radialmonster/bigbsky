import { useEffect, useRef } from "react";
import type { FeedItem } from "../../api";
import { hydrateProfileSelfThreads, mayStartSelfThread } from "../../lib/loaders";
import { isThreadedFeedItem, threadMarkerMatch, type FeedRow } from "../../lib/threads";

// Look only inside the virtual window, after scrolling settles. The feed is
// readable immediately and a failed lookup leaves its original card intact.
export function useFeedThreads(
  rows: FeedRow[],
  start: number,
  end: number,
  onParts?: (roots: FeedItem[], parts: FeedItem[]) => void,
) {
  const checked = useRef(new WeakSet<FeedItem>());
  useEffect(() => {
    if (!onParts) return;
    const candidates: FeedItem[] = [];
    for (const row of rows.slice(start, end + 1)) {
      const root = isThreadedFeedItem(row) ? row.root : row;
      if (checked.current.has(root) || root.post.record.reply || !mayStartSelfThread(root)) continue;
      if (isThreadedFeedItem(row)) {
        const marker = threadMarkerMatch(root.post.record.text || "");
        const tail = row.replies[row.replies.length - 1].post;
        if (marker ? row.replies.length + 1 >= marker.total : tail.replyCount === 0) continue;
      }
      candidates.push(root);
    }
    if (!candidates.length) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      for (let i = 0; i < candidates.length; i += 2) {
        const roots = candidates.slice(i, i + 2);
        const hydrated = await hydrateProfileSelfThreads(roots, controller.signal);
        if (controller.signal.aborted) return;
        roots.forEach((root) => checked.current.add(root));
        if (hydrated.length > roots.length) onParts(roots, hydrated);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [rows, start, end, onParts]);
}

# TODO

Working checklist. Update it in the same commit as the work. Longer discussion
lives in GitHub issues; link the number where one exists.

## Now

- [ ] [#57](https://github.com/radialmonster/bigbsky/issues/57) With a test account, complete both sign-in and registration from **Subscribe**. Confirm each returns to the selected feed, saves it once in My Feeds and keeps it there after reload.

## Check back

- [ ] A visit from a phone on mobile data shows up in Web Analytics (none recorded yet; the router ad blocker hides visits from this network)
- [ ] Has Bluesky enabled post editing? Then switch ours on

## Done

- [x] [#57](https://github.com/radialmonster/bigbsky/issues/57) Show **Subscribed** on saved feeds and link to feed management. Verified the existing pinned Artists: Trending entry after reload. Both live OAuth entry points reached Bluesky without submitting a new account or changing subscriptions.

- [x] [#55](https://github.com/radialmonster/bigbsky/issues/55) Verified two live starter pack short links, signed-in video, Followers you know and Activity subscriptions. Explain missing permissions and empty lists separately.

- [x] [#52](https://github.com/radialmonster/bigbsky/issues/52) Reserve extra space for visible photos and videos before measurement. Capture the reading position immediately before navigation. Verified mobile header offsets, media and quote sizes, and returning from a post on phone, desktop and ultrawide screens.

- [x] Add **Subscribe** to public feed headers and carry the chosen feed through Bluesky sign-in or registration (#57). Verified the live dialog at 390px and 1920px. Tested the return and save with a simulated account.
- [x] Render only nearby feed rows on mobile and preserve the reading position as post heights change (#56). A 10,000-post test kept 11–16 rows mounted on mobile and desktop. Loaded post data still grows with pagination.
- [x] Add follower, engagement, discovery, starter pack and activity pages, notification and reader settings links, and the shared single-post scrollbar (#55). Messages still open on Bluesky.
- [x] Refresh upstream references and point AGENTS.md to bps-website and the moved AT Protocol lexicons.
- [x] Expand shortened URL labels without rewriting links. Recognize domain-swapped feed, list, search and saved paths. Offer the original Bluesky destination for unsupported pages (#54).
- [x] Complete visible author threads on Home without blocking first paint (#53).
- [x] Refine Comfortable, Compact and Media feeds, mobile actions and side panels. Compact splits rich posts based on available feed width (#52).

### Bluesky and AT Protocol review, 2026-12-14

- [x] Show "Edited" label on edited posts (`postView.editedAt`)
- [x] Verification checkmarks (`author.verification`)
- [x] Play GIF-marked videos like GIFs (`presentation: "gif"`): muted, looping
- [x] Edit own post (#9): built, OFF (`POST_EDITING_ENABLED` in `src/lib/postEditing.ts`). Text only, on feed cards; not yet in thread view or media layout, no alt-text/language edits. Never run against the real service
- [x] Pronouns and profile links on profiles
- [x] Richer link cards for articles, galleries, livestreams
- [x] Post search uses `app.bsky.feed.searchPostsV2`. Verified signed in 2026-12-14
- [x] Upgrade all dependencies, including the OAuth client 0.6.0 (Vite 8, Vitest 5, TypeScript 7)
- [x] Drafts synced with the official app, listed under the composer. Save, list and delete verified signed in 2026-12-14; not yet checked in the official app
- [x] Video upload in composer (#30): single-request upload, 100 MB. Upload, post, playback and delete verified 2026-12-14. The official app uses multipart upload; switch if the single request stops working
- [x] Author threads are completed in every feed, not only Home (News shows ændra's pinned post as one 10-post card)
- [x] Docs moved: docs.bsky.app -> bsky.network (update `AGENTS.md`)

### Operations and tooling

- [x] 2026-12-15 (02:00 UTC): requests fell from about 11,000 an hour to 400-650 after the challenge rule, over the first 3 hours
- [x] 2026-12-14: Turned off Bot Fight Mode, which was blocking sign-in; clearer error for that case
- [x] 2026-12-14: Cloudflare challenge rule for the profile crawler
- [x] 2026-12-14: Allow Web Analytics beacon in CSP
- [x] 2026-12-14: Fix 53 tests failing on Node 26

# TODO

Working checklist. Update it in the same commit as the work. Longer discussion
lives in GitHub issues; link the number where one exists.

Source: Bluesky/atproto news review, 2026-12-14.

## Now

- [x] Subscribe from a public feed through Bluesky sign-in or registration and return to the selected feed (#57).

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
- [x] Docs moved: docs.bsky.app -> bsky.network (update `AGENTS.md`)

## Check back

- [x] 2026-12-15 (02:00 UTC): requests fell from about 11,000 an hour to 400-650 after the challenge rule, over the first 3 hours
- [ ] A visit from a phone on mobile data shows up in Web Analytics (none recorded yet; the router ad blocker hides visits from this network)
- [ ] Has Bluesky enabled post editing? Then switch ours on

## Done

- [x] Window mobile feed rows against the document viewport and compensate for measured height changes above it (#56).

- [x] Native follower, engagement, discovery, starter pack and activity pages, notification and reader settings links, and single-post scrollbar (#55). Messages still open on Bluesky.
- [x] Refresh upstream references and point AGENTS.md to bps-website and the moved AT Protocol lexicons.

- [x] Expand shortened URL labels without rewriting links. Recognize domain-swapped feed, list, search and saved paths. Offer the original Bluesky destination for unsupported pages (#54).

- [x] Complete visible author threads on Home without blocking first paint (#53).

- [x] Refine Comfortable, Compact and Media feeds, mobile actions and side panels. Compact splits rich posts based on available feed width (#52).

- [x] 2026-12-14: Turned off Bot Fight Mode, which was blocking sign-in; clearer error for that case
- [x] 2026-12-14: Cloudflare challenge rule for the profile crawler
- [x] 2026-12-14: Allow Web Analytics beacon in CSP
- [x] 2026-12-14: Fix 53 tests failing on Node 26

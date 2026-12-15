# TODO

Working checklist. Update it in the same commit as the work. Longer discussion
lives in GitHub issues; link the number where one exists.

Source: Bluesky/atproto news review, 2026-12-14.

## Now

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

- [ ] 2026-12-15: bot traffic still low in Cloudflare after the challenge rule
- [ ] 2026-12-15: a visit from mobile data shows up in Web Analytics
- [ ] Has Bluesky enabled post editing? Then switch ours on

## Done

- [x] 2026-12-14: Turned off Bot Fight Mode, which was blocking sign-in; clearer error for that case
- [x] 2026-12-14: Cloudflare challenge rule for the profile crawler
- [x] 2026-12-14: Allow Web Analytics beacon in CSP
- [x] 2026-12-14: Fix 53 tests failing on Node 26

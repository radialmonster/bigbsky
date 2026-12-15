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
- [ ] Post search: move to `app.bsky.feed.searchPostsV2` (new `rpc:` permission; bundle with drafts/video so users re-consent once)
- [x] Upgrade `@atproto/api` to 0.34 (2026-12-14; signed-in actions still need an operator check)
- [ ] Upgrade OAuth client (pinned at 0.4.1 for a disposal bug, see `src/auth.dispose.test.ts`; needs a hand-verified sign-in)
- [ ] Sync drafts with the official app (`app.bsky.draft.*`; new permission). Needs a decision on where the drafts list lives
- [ ] Video upload in composer (#30), using the multipart `app.bsky.video.*` upload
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

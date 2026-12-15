# TODO

Working checklist. Update it in the same commit as the work. Longer discussion
lives in GitHub issues; link the number where one exists.

Source: Bluesky/atproto news review, 2026-12-14.

## Now

- [x] Show "Edited" label on edited posts (`postView.editedAt`)
- [x] Verification checkmarks (`author.verification`)
- [x] Play GIF-marked videos like GIFs (`presentation: "gif"`): muted, looping
- [ ] Edit own post (#9): build it, leave it OFF until Bluesky enables editing. One edit, 5 minutes, text/langs/alt text only
- [x] Pronouns and profile links on profiles
- [x] Richer link cards for articles, galleries, livestreams
- [ ] Post search: move to `app.bsky.feed.searchPostsV2`
- [ ] Upgrade `@atproto/api` (0.16 -> latest) and OAuth client
- [ ] Sync drafts with the official app (`app.bsky.draft.*`; needs a new OAuth permission, so users must re-consent)
- [ ] Video upload in composer (#30), using the multipart `app.bsky.video.*` upload
- [x] Docs moved: docs.bsky.app -> bsky.network (update `AGENTS.md`)

## Check back

- [ ] 2026-12-15: bot traffic still low in Cloudflare after the challenge rule
- [ ] 2026-12-15: a visit from mobile data shows up in Web Analytics
- [ ] Has Bluesky enabled post editing? Then switch ours on

## Done

- [x] 2026-12-14: Cloudflare challenge rule for the profile crawler
- [x] 2026-12-14: Allow Web Analytics beacon in CSP
- [x] 2026-12-14: Fix 53 tests failing on Node 26

---
packages:
  '@pluxum/domain':
    type: minor
  '@pluxum/sdk':
    type: minor
  '@pluxum/ui':
    type: minor
---

## A slot for reactions

`post.reactions` holds one-press answers to a post: a like, an emoji with its count. They sit in a
row in the floor's head, before its number, and in a note's card. Mark a reaction nobody has used
with `data-reaction-unused` and a floor shows it only while it is hovered or focused.

The forum's own like moved there from `post.footer`. In a replaced `PostHeader`, `actions` now
includes the reactions and the floor's number, so a replacement no longer draws the number itself.

## Holding a navigation

`useNavigationGuard` asks before a navigation throws something away, and any number of them work on
one page. The browser's back button now closes an open `BottomSheet` before it leaves the page.
`whenPageUnlocks` runs a scroll once a closing sheet or dialog lets the page scroll again.

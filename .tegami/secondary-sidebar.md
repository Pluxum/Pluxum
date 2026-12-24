---
packages:
  '@pluxum/sdk':
    type: minor
  '@pluxum/ui':
    type: minor
---

## Plugin pages can use the second column

`aside: true` with the new `SidePanes` component gives a plugin page a list or menu column beside its
main pane, and `panel` lets a page open beside whatever the member is reading (`useSetSidePanel`).
Messages, notifications, moderation, administration, the plugin market and the new `/settings` page
use them. A thread opened from the overview keeps the overview's feed beside it, at `/home/t/:id`.

`SegmentNav` is now a row of underlined words instead of a bordered box. Its choices can be buttons
(`id` and `onSelect`) as well as links, `column` fits it under a side column's head, and `SegmentCount`
shows how many a choice holds.

Every side column can be folded, with the button in its head or with `[`, and each page remembers its
own. A pane's head and the line under it no longer move with the content when another page or item
opens; a head that a plugin draws itself joins in with the class `lg:pane-head`.

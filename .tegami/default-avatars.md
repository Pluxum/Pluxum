---
packages:
  '@pluxum/domain':
    type: minor
---

## Default avatars are pictures of the account

The forum draws a member's default avatar once, when the account is created, and serves it as a PNG at
`/api/forum/avatars/<user ID>.png`. `defaultAvatarUrlOf` names that address; `avatarUrlOf` still names
the uploaded picture only.

# ActivityPub 联邦协议

使 Pluxum 成员可以通过 Mastodon / Pleroma / Lemmy 等联邦宇宙节点被发现、关注并推送公开讨论：

- 提供 `/.well-known/webfinger`、`/.well-known/nodeinfo`、`/nodeinfo/2.0` 与 `/ap/users/:handle` 标准 JSON-LD 接口。
- 使用 RSA-2048 HTTP Signatures 验证收件箱投递并签名出站活动；私密版块内容绝不对外暴露。

```slot:status

```

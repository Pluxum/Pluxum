# 帖子关系图谱（Relation Graph）

聚合 `@pluxum/quotes`（转发与链接引用）和 `@pluxum/forks`（分叉衍生主题）构成的有向关系网：

- 节点按当前读者实际有权限查看的版块实时过滤，私密版块节点与关联边永不泄露。
- 前端提供主题侧边栏邻域预览与 `/graph` 全屏交互式图谱页。

::slot[status]

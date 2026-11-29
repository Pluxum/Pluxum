# 浏览器推送

通过 Web Push（VAPID）向已订阅浏览器推送通知。服务端的 VAPID 密钥对存放在本插件的 Vault 记录 `vapid-keys` 中，推送联系地址来自 `Pluxum Auth` 的论坛公开地址。若启动时 Vault 尚未解锁，解锁后可点击下方按钮重新加载密钥，无需重启插件。

::slot[status]

## VAPID 密钥

::slot[reloadKeys]

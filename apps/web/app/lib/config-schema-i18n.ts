import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { DEFAULT_LOCALE, localeFallbackChain } from '@pluxum/domain'
import type {
	JsonSchemaLocaleMeta,
	JsonSchemaProperty,
	JsonSchemaUiHints,
	PluginConfigSchema,
} from './admin-p4'

// Static Lingui descriptors for built-in plugin config schemas so production builds (which hash
// Lingui message IDs) translate titles, descriptions, placeholders, item/add labels, and enum labels.
const CONFIG_TEXT: Readonly<Record<string, MessageDescriptor>> = {
	// Core
	站点信息: msg`站点信息`,
	站点名称: msg`站点名称`,
	标语: msg`标语`,
	'页脚副标题，可留空': msg`页脚副标题，可留空`,
	站点简介: msg`站点简介`,
	'SEO 摘要': msg`SEO 摘要`,
	默认主题: msg`默认主题`,
	'Nord（暗）': msg`Nord（暗）`,
	'Dusk（暗）': msg`Dusk（暗）`,
	'Frost（亮）': msg`Frost（亮）`,
	'Sand（亮）': msg`Sand（亮）`,
	多语言翻译: msg`多语言翻译`,
	留空使用默认文字: msg`留空使用默认文字`,
	动态与热度: msg`动态与热度`,
	动态字数上限: msg`动态字数上限`,
	不影响主题和回复: msg`不影响主题和回复`,
	热门衰减: msg`热门衰减`,
	'(回复+互动) / (小时+2)^n，越大新帖越靠前': msg`(回复+互动) / (小时+2)^n，越大新帖越靠前`,
	界面组件: msg`界面组件`,
	// Cache
	'列表缓存时间（秒）': msg`列表缓存时间（秒）`,
	写入时自动失效: msg`写入时自动失效`,
	渲染结果条数: msg`渲染结果条数`,
	进程内存缓存上限: msg`进程内存缓存上限`,
	// Footer
	'显示「站内」栏': msg`显示「站内」栏`,
	链接栏目: msg`链接栏目`,
	栏目: msg`栏目`,
	添加栏目: msg`添加栏目`,
	栏目标题: msg`栏目标题`,
	链接: msg`链接`,
	添加链接: msg`添加链接`,
	文字: msg`文字`,
	'/ 站内 · http(s) 外链 · mailto:/tel:/sms:': msg`/ 站内 · http(s) 外链 · mailto:/tel:/sms:`,
	'/c/general、https://… 或 mailto:…': msg`/c/general、https://… 或 mailto:…`,
	图标链接: msg`图标链接`,
	添加图标链接: msg`添加图标链接`,
	图标: msg`图标`,
	邮件: msg`邮件`,
	名称: msg`名称`,
	悬停与读屏文字: msg`悬停与读屏文字`,
	附注文字: msg`附注文字`,
	'如版权、备案号': msg`如版权、备案号`,
	附注: msg`附注`,
	添加附注: msg`添加附注`,
	附注多语言翻译: msg`附注多语言翻译`,
	'按附注顺序填写，留空使用默认文字': msg`按附注顺序填写，留空使用默认文字`,
	添加附注译文: msg`添加附注译文`,
	// Auth
	论坛公开地址: msg`论坛公开地址`,
	'OIDC Client Secret': msg`OIDC Client Secret`,
	'公开客户端留空，仅用 PKCE': msg`公开客户端留空，仅用 PKCE`,
	'必须包含 openid': msg`必须包含 openid`,
	'添加 scope': msg`添加 scope`,
	登录按钮文字: msg`登录按钮文字`,
	留空用默认文字: msg`留空用默认文字`,
	登录按钮多语言文字: msg`登录按钮多语言文字`,
	同时退出身份提供商: msg`同时退出身份提供商`,
	'本地退出后同步结束 OIDC 端会话（需提供方支持 RP-Initiated Logout）': msg`本地退出后同步结束 OIDC 端会话（需提供方支持 RP-Initiated Logout）`,
	会话: msg`会话`,
	'Redis 连接': msg`Redis 连接`,
	'需在 REDIS_CONNECTIONS 中声明': msg`需在 REDIS_CONNECTIONS 中声明`,
	'空闲过期（秒）': msg`空闲过期（秒）`,
	'默认 7 天': msg`默认 7 天`,
	'最长有效期（秒）': msg`最长有效期（秒）`,
	'默认 30 天，不短于空闲过期': msg`默认 30 天，不短于空闲过期`,
	'测试登录令牌（SHA-256）': msg`测试登录令牌（SHA-256）`,
	'仅存 SHA-256；留空关闭 /auth/test-login': msg`仅存 SHA-256；留空关闭 /auth/test-login`,
	管理员: msg`管理员`,
	'OIDC 用户标识（sub），登录即授管理员': msg`OIDC 用户标识（sub），登录即授管理员`,
	'用户 sub': msg`用户 sub`,
	添加管理员: msg`添加管理员`,
	// Accounts
	启用邮箱密码账号: msg`启用邮箱密码账号`,
	'关闭后仅禁用邮箱登录/注册；请确保 OIDC 与非本地管理员可用': msg`关闭后仅禁用邮箱登录/注册；请确保 OIDC 与非本地管理员可用`,
	注册: msg`注册`,
	开放: msg`开放`,
	关闭: msg`关闭`,
	邮箱验证: msg`邮箱验证`,
	'发帖与互动前需验证邮箱；发信失败时不拦': msg`发帖与互动前需验证邮箱；发信失败时不拦`,
	需要: msg`需要`,
	不需要: msg`不需要`,
	密码最短长度: msg`密码最短长度`,
	'重设链接有效期（分钟）': msg`重设链接有效期（分钟）`,
	登录与注册限频: msg`登录与注册限频`,
	'登录尝试 / 同一 IP 对同一邮箱 / 15 分钟': msg`登录尝试 / 同一 IP 对同一邮箱 / 15 分钟`,
	'登录尝试 / IP / 15 分钟': msg`登录尝试 / IP / 15 分钟`,
	'注册 / IP / 小时': msg`注册 / IP / 小时`,
	'重设邮件 / 邮箱 / 小时': msg`重设邮件 / 邮箱 / 小时`,
	// Mail
	发送邮件: msg`发送邮件`,
	'SMTP 服务器': msg`SMTP 服务器`,
	端口: msg`端口`,
	加密方式: msg`加密方式`,
	'TLS（连接即加密）': msg`TLS（连接即加密）`,
	'STARTTLS（连接后升级，必须成功）': msg`STARTTLS（连接后升级，必须成功）`,
	'不加密（只用于本机中继）': msg`不加密（只用于本机中继）`,
	用户名: msg`用户名`,
	留空不登录: msg`留空不登录`,
	'SMTP 密码': msg`SMTP 密码`,
	'仅保存在服务端密钥存储中；留空保留已存密码': msg`仅保存在服务端密钥存储中；留空保留已存密码`,
	发件地址: msg`发件地址`,
	发件人名称: msg`发件人名称`,
	留空用站点名: msg`留空用站点名`,
	默认邮件语言: msg`默认邮件语言`,
	邮件模板: msg`邮件模板`,
	通知主题: msg`通知主题`,
	通知正文: msg`通知正文`,
	查看按钮: msg`查看按钮`,
	通知页脚: msg`通知页脚`,
	邮件设置链接: msg`邮件设置链接`,
	退订链接: msg`退订链接`,
	测试邮件主题: msg`测试邮件主题`,
	测试邮件正文: msg`测试邮件正文`,
	'留空用默认。可用：{siteName}': msg`留空用默认。可用：{siteName}`,
	'留空用默认。可用：{siteName}、{title}': msg`留空用默认。可用：{siteName}、{title}`,
	'留空用默认。可用：{siteName}、{title}、{body}': msg`留空用默认。可用：{siteName}、{title}、{body}`,
	// Notifications & Digest
	回复摘要长度: msg`回复摘要长度`,
	仅影响新通知: msg`仅影响新通知`,
	触发回顾的离开小时数: msg`触发回顾的离开小时数`,
	'离开超过该时长且有值得看的内容时，首页展示「你离开期间」': msg`离开超过该时长且有值得看的内容时，首页展示「你离开期间」`,
	两次回顾的最短间隔天数: msg`两次回顾的最短间隔天数`,
	间隔内再次回来不展示: msg`间隔内再次回来不展示`,
	开启摘要邮件: msg`开启摘要邮件`,
	发送摘要邮件的离开天数: msg`发送摘要邮件的离开天数`,
	'一直未回来时间隔逐次翻倍，连发 3 封后停止': msg`一直未回来时间隔逐次翻倍，连发 3 封后停止`,
	摘要邮件发送时刻: msg`摘要邮件发送时刻`,
	'0 至 23 点': msg`0 至 23 点`,
	摘要邮件时区: msg`摘要邮件时区`,
	// Search
	自定义词: msg`自定义词`,
	保存后重建索引: msg`保存后重建索引`,
	词: msg`词`,
	添加词: msg`添加词`,
	摘要长度: msg`摘要长度`,
	// Media
	存储桶: msg`存储桶`,
	保留以兼容旧配置: msg`保留以兼容旧配置`,
	'每账号附件配额（MiB）': msg`每账号附件配额（MiB）`,
	超出后无法继续上传附件: msg`超出后无法继续上传附件`,
	'附件大小上限（MiB）': msg`附件大小上限（MiB）`,
	'上限 20 MiB': msg`上限 20 MiB`,
	'头像大小上限（MiB）': msg`头像大小上限（MiB）`,
	'上限 5 MiB': msg`上限 5 MiB`,
	允许的文档类型: msg`允许的文档类型`,
	图片始终允许: msg`图片始终允许`,
	类型: msg`类型`,
	添加类型: msg`添加类型`,
	字体文件: msg`字体文件`,
	'服务器路径，叠加 FONT_FILES 环境变量': msg`服务器路径，叠加 FONT_FILES 环境变量`,
	字体路径: msg`字体路径`,
	添加字体: msg`添加字体`,
	// Modes
	功能: msg`功能`,
	关闭后保留已有数据: msg`关闭后保留已有数据`,
	投票: msg`投票`,
	'Wiki 楼': msg`Wiki 楼`,
	现场帖: msg`现场帖`,
	定时与时间胶囊: msg`定时与时间胶囊`,
	树洞马甲: msg`树洞马甲`,
	最大提前定时天数: msg`最大提前定时天数`,
	'默认匿名版块 Slug': msg`默认匿名版块 Slug`,
	'英文逗号分隔，对应版块自动匿名': msg`英文逗号分隔，对应版块自动匿名`,
	允许成员发布普通主题时设为匿名树洞: msg`允许成员发布普通主题时设为匿名树洞`,
	// Posts & Bounty
	点赞的热度: msg`点赞的热度`,
	'回复计 1 分，仅影响新操作': msg`回复计 1 分，仅影响新操作`,
	'「有用」的热度': msg`「有用」的热度`,
	仅影响新操作: msg`仅影响新操作`,
	'开启「有用」的版块': msg`开启「有用」的版块`,
	'填版块 slug，其余仅点赞': msg`填版块 slug，其余仅点赞`,
	版块标识: msg`版块标识`,
	添加版块: msg`添加版块`,
	沉睡天数: msg`沉睡天数`,
	仅影响新回复: msg`仅影响新回复`,
	'点赞与「有用」': msg`点赞与「有用」`,
	采纳答案: msg`采纳答案`,
	未读标记: msg`未读标记`,
	草稿同步: msg`草稿同步`,
	老帖被顶起: msg`老帖被顶起`,
	'@提及': msg`@提及`,
	楼层时间线: msg`楼层时间线`,
	新成员初始积分: msg`新成员初始积分`,
	'发帖 / 回复奖励积分': msg`发帖 / 回复奖励积分`,
	收到表态奖励积分: msg`收到表态奖励积分`,
	最小悬赏积分: msg`最小悬赏积分`,
	最大悬赏积分: msg`最大悬赏积分`,
	'默认悬赏有效期（天）': msg`默认悬赏有效期（天）`,
	// Moderation, Rates & Trust
	屏蔽词: msg`屏蔽词`,
	不区分大小写与全半角: msg`不区分大小写与全半角`,
	添加屏蔽词: msg`添加屏蔽词`,
	次数: msg`次数`,
	'0 不限': msg`0 不限`,
	'时间窗口（分钟）': msg`时间窗口（分钟）`,
	发主题: msg`发主题`,
	回帖: msg`回帖`,
	编辑: msg`编辑`,
	'豁免「不受写入限频」权限的持有者': msg`豁免「不受写入限频」权限的持有者`,
	默认版主与管理员持有: msg`默认版主与管理员持有`,
	'TL1 所需访问天数': msg`TL1 所需访问天数`,
	'TL1 所需阅读主题数': msg`TL1 所需阅读主题数`,
	'TL1 所需阅读秒数': msg`TL1 所需阅读秒数`,
	'TL2 所需访问天数': msg`TL2 所需访问天数`,
	'TL2 所需阅读主题数': msg`TL2 所需阅读主题数`,
	'TL2 所需发帖数': msg`TL2 所需发帖数`,
	'TL2 所需获赞数': msg`TL2 所需获赞数`,
	'TL3 所需访问天数': msg`TL3 所需访问天数`,
	'TL3 所需阅读主题数': msg`TL3 所需阅读主题数`,
	'TL3 所需发帖数': msg`TL3 所需发帖数`,
	'TL3 所需获赞数': msg`TL3 所需获赞数`,
	'TL0 禁止发表外链': msg`TL0 禁止发表外链`,
	'TL0 每小时最多发帖/回复': msg`TL0 每小时最多发帖/回复`,
	// Integrations
	'启用 ActivityPub 联邦': msg`启用 ActivityPub 联邦`,
	'对外公网 Origin（可选）': msg`对外公网 Origin（可选）`,
	'留空沿用 Auth 公网地址': msg`留空沿用 Auth 公网地址`,
	'屏蔽的远程实例域名（逗号分隔）': msg`屏蔽的远程实例域名（逗号分隔）`,
	'启用 AI 总结与翻译': msg`启用 AI 总结与翻译`,
	启用相似讨论推荐: msg`启用相似讨论推荐`,
	'启用 AI Bot 账号': msg`启用 AI Bot 账号`,
	'启用个人访问令牌（PAT）': msg`启用个人访问令牌（PAT）`,
	'关闭后已创建的 Bot 令牌同步失效': msg`关闭后已创建的 Bot 令牌同步失效`,
	'启用 MCP 接口': msg`启用 MCP 接口`,
	'启用事件 Webhook': msg`启用事件 Webhook`,
	'OpenAI 兼容 API Base URL': msg`OpenAI 兼容 API Base URL`,
	'仅保存在服务端密钥存储中；留空保留已存密钥': msg`仅保存在服务端密钥存储中；留空保留已存密钥`,
	'LLM 模型名称': msg`LLM 模型名称`,
	// Market
	安全清单签名密钥: msg`安全清单签名密钥`,
	'留空时自动生成；仅在轮换签名密钥时填写。': msg`留空时自动生成；仅在轮换签名密钥时填写。`,
}

function pickMetaOverride(
	node: JsonSchemaProperty,
	locale: string,
): JsonSchemaLocaleMeta | undefined {
	const map = node['x-i18n']
	if (map === undefined || locale === DEFAULT_LOCALE) return undefined
	const chain = localeFallbackChain(locale)
	const stopAt = chain.indexOf(DEFAULT_LOCALE)
	const candidates = stopAt === -1 ? chain : chain.slice(0, stopAt)
	for (const candidate of candidates) {
		const found = map[candidate]
		if (found !== undefined) return found
	}
	return undefined
}

function translateConfigText(
	i18n: I18n,
	raw: string | undefined,
	override: string | undefined,
): string | undefined {
	if (override !== undefined && override !== '') return override
	if (raw === undefined) return undefined
	const descriptor = CONFIG_TEXT[raw]
	return descriptor ? i18n._(descriptor) : raw
}

function localizeHints(
	i18n: I18n,
	hints: JsonSchemaUiHints | undefined,
	override: JsonSchemaLocaleMeta | undefined,
): JsonSchemaUiHints | undefined {
	if (hints === undefined) return undefined
	const enumLabels = hints.enumLabels
		? Object.fromEntries(
				Object.entries(hints.enumLabels).map(([key, value]) => [
					key,
					translateConfigText(i18n, value, override?.enumLabels?.[key]) ?? value,
				]),
			)
		: undefined
	return {
		...hints,
		...(hints.placeholder !== undefined || override?.placeholder !== undefined
			? { placeholder: translateConfigText(i18n, hints.placeholder, override?.placeholder) }
			: {}),
		...(hints.itemLabel !== undefined || override?.itemLabel !== undefined
			? { itemLabel: translateConfigText(i18n, hints.itemLabel, override?.itemLabel) }
			: {}),
		...(hints.addLabel !== undefined || override?.addLabel !== undefined
			? { addLabel: translateConfigText(i18n, hints.addLabel, override?.addLabel) }
			: {}),
		...(enumLabels === undefined ? {} : { enumLabels }),
	}
}

function localizeNode(i18n: I18n, node: JsonSchemaProperty): JsonSchemaProperty {
	const override = pickMetaOverride(node, i18n.locale)
	const properties = node.properties
		? Object.fromEntries(
				Object.entries(node.properties).map(([key, prop]) => [key, localizeNode(i18n, prop)]),
			)
		: undefined
	const items = node.items ? localizeNode(i18n, node.items) : undefined
	const hints = localizeHints(i18n, node['x-ui'], override)
	return {
		...node,
		...(node.title !== undefined || override?.title !== undefined
			? { title: translateConfigText(i18n, node.title, override?.title) }
			: {}),
		...(node.description !== undefined || override?.description !== undefined
			? { description: translateConfigText(i18n, node.description, override?.description) }
			: {}),
		...(hints === undefined ? {} : { 'x-ui': hints }),
		...(properties === undefined ? {} : { properties }),
		...(items === undefined ? {} : { items }),
	}
}

/** Localizes a plugin config JSON Schema in the visitor's language (prefers `x-i18n`, then built-in catalog). */
export function localizeConfigSchema(schema: PluginConfigSchema, i18n: I18n): PluginConfigSchema {
	if (i18n.locale === DEFAULT_LOCALE) return schema
	return { ...localizeNode(i18n, schema), type: 'object' }
}

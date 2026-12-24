import type { I18n } from '@lingui/core'
import { select, t } from '@lingui/core/macro'
import type { ErrorKey, ErrorParams } from '@pluxum/domain'

// The forum API reports an error as a key with parameters (`@pluxum/domain` errors) beside a
// Chinese fallback `message`. This file words every key in the visitor's language. A key it does
// not know (a newer API) shows the fallback. tests/api-errors.test.ts keeps the Chinese here in
// step with the API's fallback text.

type Params = ErrorParams | undefined

const text = (params: Params, name: string): string => {
	const value = params?.[name]
	return typeof value === 'string' ? value : ''
}
const count = (params: Params, name: string): number => {
	const value = params?.[name]
	return typeof value === 'number' ? value : 0
}

/** "30 秒" / "5 分钟" / "2 小时", rounded up. */
function waitText(i18n: I18n, seconds: number): string {
	if (seconds < 60) return t(i18n)`${seconds} 秒`
	const minutes = Math.ceil(seconds / 60)
	if (minutes < 60) return t(i18n)`${minutes} 分钟`
	const hours = Math.ceil(minutes / 60)
	return t(i18n)`${hours} 小时`
}

const TEXT: Readonly<Record<ErrorKey, (i18n: I18n, params: Params) => string>> = {
	'auth.required': (i18n) => t(i18n)`请先登录`,
	'permission.denied': (i18n) => t(i18n)`没有权限`,
	'request.invalid': (i18n) => t(i18n)`请求参数无效`,
	'request.unparsable': (i18n) => t(i18n)`请求内容无法解析`,
	'request.method': (i18n) => t(i18n)`请求方法不支持`,
	'request.cross_site': (i18n) => t(i18n)`不允许跨站请求`,
	'request.too_large': (i18n) => t(i18n)`提交的内容过大`,
	'route.not_found': (i18n) => t(i18n)`接口不存在`,
	'server.internal': (i18n) => t(i18n)`服务器内部错误`,
	'login.unavailable': (i18n) => t(i18n)`登录服务暂不可用`,
	'login.not_configured': (i18n) => t(i18n)`登录尚未配置`,
	'entity.not_found': (i18n, params) => {
		const entity = text(params, 'entity')
		return t(i18n)`${select(entity, {
			category: '版块',
			user: '用户',
			post: '帖子',
			thread: '主题',
			floor: '楼层',
			report: '举报记录',
			notification: '通知',
			file: '文件',
			conversation: '会话',
			message: '私信',
			tag: '话题',
			collection: '收藏夹',
			poll: '投票',
			annotation: '批注',
			fork: '分叉记录',
			bounty: '悬赏',
			capsule: '时间胶囊',
			scheduled_post: '定时帖子',
			token: '访问令牌',
			webhook: 'Webhook',
			plugin: '插件',
			bot: '机器人账号',
			other: '内容',
		})}不存在`
	},
	'field.not_text': (i18n, params) => {
		const name = fieldLabel(i18n, text(params, 'field'))
		return t(i18n)`${name}必须是文本`
	},
	'field.empty': (i18n, params) => {
		const name = fieldLabel(i18n, text(params, 'field'))
		return t(i18n)`${name}不能为空`
	},
	'field.required': (i18n, params) => {
		const name = fieldLabel(i18n, text(params, 'field'))
		return t(i18n)`请填写${name}`
	},
	'field.bad_chars': (i18n, params) => {
		const name = fieldLabel(i18n, text(params, 'field'))
		return t(i18n)`${name}包含不允许的字符`
	},
	'field.too_long': (i18n, params) => {
		const name = fieldLabel(i18n, text(params, 'field'))
		const max = count(params, 'max')
		return t(i18n)`${name}不能超过 ${max} 个字符`
	},
	'handle.too_short': (i18n, params) => {
		const min = count(params, 'min')
		return t(i18n)`用户名至少需要 ${min} 个字符`
	},
	'handle.format': (i18n) =>
		t(i18n)`用户名需小写字母开头，仅含小写字母、数字、-、_，不能以符号结尾`,
	'handle.taken': (i18n) => t(i18n)`用户名已被使用`,
	'slug.format': (i18n) => t(i18n)`标识只能包含小写字母、数字和连字符`,
	'slug.derive_failed': (i18n) => t(i18n)`无法从名称生成标识，请手动填写`,
	'position.not_integer': (i18n) => t(i18n)`排序必须是整数`,
	'role.unknown': (i18n) => t(i18n)`未知的角色`,
	'role.id_invalid': (i18n) =>
		t(i18n)`角色标识需以小写字母开头，只能包含小写字母、数字和连字符（2–32 个字符）`,
	'role.id_taken': (i18n) => t(i18n)`角色标识已被使用`,
	'role.name_invalid': (i18n) => t(i18n)`角色名称不能为空，且不能超过 32 个字符`,
	'role.weight_invalid': (i18n, params) => {
		const min = count(params, 'min')
		const max = count(params, 'max')
		return t(i18n)`权重必须是 ${min} 到 ${max} 之间的整数`
	},
	'role.weight_taken': (i18n) => t(i18n)`已有角色使用这个权重`,
	'role.parent_invalid': (i18n) => t(i18n)`继承的角色不存在，或会形成循环继承`,
	'role.color_invalid': (i18n) => t(i18n)`颜色必须是 #rrggbb 格式`,
	'role.built_in': (i18n) => t(i18n)`内置角色不能这样修改`,
	'role.implied': (i18n) => t(i18n)`游客和成员是自动拥有的角色，不能手动分配`,
	'role.outranked': (i18n) => t(i18n)`只能管理权重低于你的角色和账号`,
	'role.grant_unheld': (i18n) => t(i18n)`只能授予你自己拥有的权限`,
	'role.last_admin': (i18n) => t(i18n)`不能移除最后一位管理员`,
	'role.admin_lockout': (i18n) => t(i18n)`这样改会让管理员失去后台或角色管理权限，未保存`,
	'role.expiry_invalid': (i18n) => t(i18n)`到期时间必须晚于现在`,
	'permission.node_invalid': (i18n) => t(i18n)`权限节点格式无效`,
	'account.invalid_subject': (i18n) => t(i18n)`无效的账号标识`,
	'account.email_invalid': (i18n) => t(i18n)`邮箱地址无效`,
	'account.email_taken': (i18n) => t(i18n)`该邮箱已注册`,
	'account.password_short': (i18n, params) => {
		const min = count(params, 'min')
		return t(i18n)`密码至少需要 ${min} 个字符`
	},
	'account.password_long': (i18n, params) => {
		const max = count(params, 'max')
		return t(i18n)`密码不能超过 ${max} 个字符`
	},
	'account.credentials': (i18n) => t(i18n)`邮箱或密码不对`,
	'account.registration_closed': (i18n) => t(i18n)`本站暂不开放注册`,
	'account.reset_invalid': (i18n) => t(i18n)`链接无效或已过期`,
	'account.reset_unavailable': (i18n) => t(i18n)`未配置邮件，请联系管理员重设`,
	'account.password_wrong': (i18n) => t(i18n)`当前密码不对`,
	'account.verify_invalid': (i18n) => t(i18n)`验证链接无效或已过期，请重新发送`,
	'account.disabled': (i18n) => t(i18n)`邮箱密码登录已停用`,
	'search.disabled': (i18n) => t(i18n)`搜索服务未启用`,
	'search.unavailable': (i18n) => t(i18n)`搜索服务暂时不可用`,
	'category.slug_taken': (i18n) => t(i18n)`版块标识已被使用`,
	'category.stream_undeletable': (i18n) => t(i18n)`动态版块不能删除`,
	'category.not_empty': (i18n) => t(i18n)`版块内已有主题，不能删除`,
	'category.kind_changed': (i18n) => t(i18n)`版块类型已变化，请重试`,
	'category.slug_anonymous': (i18n) =>
		t(i18n)`匿名设置按标识登记了这个版块，请先在匿名设置里移除它再改标识`,
	'thread.note_no_title': (i18n) => t(i18n)`动态不需要标题`,
	'thread.note_untitled': (i18n) => t(i18n)`动态没有标题`,
	'thread.convert_needs_title': (i18n) => t(i18n)`转为主题帖需要一个标题`,
	'thread.topic_not_to_stream': (i18n) => t(i18n)`主题帖不能移到动态里`,
	'thread.locked': (i18n) => t(i18n)`主题已锁定，不能回复`,
	'thread.move_exposes': (i18n) => t(i18n)`能看到目标版块的人更多，只有版主可以这样移动主题`,
	'post.opening_undeletable': (i18n) => t(i18n)`主楼不可单独删除，请删除主题`,
	'post.edited_meanwhile': (i18n) => t(i18n)`这条帖子在你编辑期间被改过，请核对后再保存`,
	'follow.self': (i18n) => t(i18n)`不能关注自己`,
	'messages.self': (i18n) => t(i18n)`不能给自己发私信`,
	'messages.closed': (i18n) => t(i18n)`对方不接收你的私信`,
	'messages.blocked': (i18n) => t(i18n)`你已屏蔽对方，解除屏蔽后才能发私信`,
	'messages.members_max': (i18n, params) => {
		const max = count(params, 'max')
		return t(i18n)`群聊最多 ${max} 人`
	},
	'solved.not_allowed': (i18n) => t(i18n)`只有楼主或版主可以采纳答案`,
	'solved.note': (i18n) => t(i18n)`动态不能采纳答案`,
	'solved.opening': (i18n) => t(i18n)`主楼不能被采纳为答案`,
	'collections.limit': (i18n, params) => {
		const max = count(params, 'max')
		return t(i18n)`最多创建 ${max} 个收藏夹`
	},
	'collections.full': (i18n, params) => {
		const max = count(params, 'max')
		return t(i18n)`单个收藏夹最多 ${max} 帖`
	},
	'collections.follow_own': (i18n) => t(i18n)`不能关注自己的收藏夹`,
	'polls.not_author': (i18n) => t(i18n)`只有楼主可以添加投票`,
	'polls.too_late': (i18n, params) => {
		const minutes = count(params, 'minutes')
		return t(i18n)`发帖超过 ${minutes} 分钟，无法添加投票`
	},
	'polls.exists': (i18n) => t(i18n)`该帖已有投票`,
	'polls.options': (i18n, params) => {
		const min = count(params, 'min')
		const max = count(params, 'max')
		return t(i18n)`投票需要 ${min} 到 ${max} 个选项`
	},
	'polls.option_duplicate': (i18n) => t(i18n)`选项不能重复`,
	'polls.deadline': (i18n, params) => {
		const days = count(params, 'days')
		return t(i18n)`截止时间要在 ${days} 天以内`
	},
	'polls.closed': (i18n) => t(i18n)`投票已截止`,
	'polls.choices': (i18n) => t(i18n)`选项无效`,
	'polls.voters_hidden': (i18n) => t(i18n)`该投票不公开投票人`,
	'reactions.useful_off': (i18n) => t(i18n)`该版块未开启「有用」`,
	'annotations.quote_mismatch': (i18n) => t(i18n)`选中的文本与原帖内容不匹配`,
	'wiki.opening_only': (i18n) => t(i18n)`只有主楼可以设为 Wiki 协作楼`,
	'trust.links_locked': (i18n, params) => {
		const minLevel = count(params, 'minLevel')
		return t(i18n)`需要达到信任等级 TL${minLevel} 后才能发送外部链接`
	},
	'bounty.insufficient_points': (i18n, params) => {
		const required = count(params, 'required')
		const balance = count(params, 'balance')
		return t(i18n)`积分不足（需要 ${required}，当前 ${balance}）`
	},
	'bounty.already_exists': (i18n) => t(i18n)`该主题已有悬赏`,
	'bounty.not_open': (i18n) => t(i18n)`该悬赏已结束或已取消`,
	'bounty.invalid_amount': (i18n, params) => {
		const min = count(params, 'min')
		const max = count(params, 'max')
		return t(i18n)`悬赏积分需在 ${min} 到 ${max} 之间`
	},
	'bounty.anonymous': (i18n) => t(i18n)`匿名主题不支持悬赏`,
	'schedule.in_past': (i18n) => t(i18n)`计划时间必须晚于现在`,
	'schedule.too_far': (i18n, params) => {
		const days = count(params, 'days')
		return t(i18n)`计划时间不能超过 ${days} 天后`
	},
	'capsule.already_exists': (i18n) => t(i18n)`该帖已是时间胶囊`,
	'capsule.locked_edit': (i18n) => t(i18n)`时间胶囊在解锁前不能编辑正文`,
	'anonymous.unavailable': (i18n) => t(i18n)`这个版块默认匿名，但匿名功能现在不可用，请稍后再发`,
	'anonymous.disabled': (i18n) => t(i18n)`当前不允许开启匿名树洞`,
	'activitypub.disabled': (i18n) => t(i18n)`联邦功能当前未启用`,
	'activitypub.blocked_domain': (i18n) => t(i18n)`该联邦域名已被屏蔽`,
	'activitypub.remote_error': (i18n) => t(i18n)`无法访问远程联邦账号`,
	'ai.unavailable': (i18n) => t(i18n)`AI 服务尚未配置或暂不可用`,
	'feature.disabled': (i18n) => t(i18n)`该功能当前未启用`,
	'ban.cannot_post': (i18n) => t(i18n)`账号已封禁，无法发帖或编辑`,
	'ban.cannot_act': (i18n) => t(i18n)`账号已封禁，无法操作`,
	'ban.cannot_sign_in': (i18n, params) => {
		const until = new Date(text(params, 'until'))
		if (Number.isNaN(until.getTime())) return t(i18n)`账号已被永久封禁，无法登录`
		const when = new Intl.DateTimeFormat(i18n.locale, {
			dateStyle: 'medium',
			timeStyle: 'short',
		}).format(until)
		return t(i18n)`账号已封禁至 ${when}，无法登录`
	},
	'ban.self': (i18n) => t(i18n)`不能封禁自己`,
	'ban.admin': (i18n) => t(i18n)`不能封禁管理员`,
	'ban.outranked': (i18n) => t(i18n)`只能封禁角色权重低于你的账号`,
	'ban.duration': (i18n) => t(i18n)`封禁时长必须大于 0`,
	'content.banned_words': (i18n) => t(i18n)`内容含违禁词`,
	'report.no_target': (i18n) => t(i18n)`缺少举报目标`,
	'report.self': (i18n) => t(i18n)`不能举报自己发送的消息`,
	'report.duplicate': (i18n) => t(i18n)`已举报，等待处理`,
	'report.bad_status': (i18n) => t(i18n)`无效的举报状态筛选`,
	'report.handled': (i18n) => t(i18n)`这条举报已经被处理过了`,
	'report.undeletable': (i18n) => t(i18n)`私信内容不能由审核队列删除`,
	'market.outdated': (i18n) => t(i18n)`这一项已经被处理过了，请刷新页面`,
	'market.range_invalid': (i18n) => t(i18n)`受影响的版本不是有效的 semver 范围，例如 <1.2.3`,
	'market.version_invalid': (i18n) => t(i18n)`修复版本不是有效的 semver 版本号，例如 1.2.3`,
	'rate.limited': (i18n, params) => {
		const bucket = text(params, 'bucket')
		const what = t(i18n)`${select(bucket, {
			threads: '发主题',
			replies: '回帖',
			edits: '编辑',
			logins: '登录',
			signups: '注册',
			resets: '重设密码',
			messages: '发私信',
			reports: '举报',
			previews: '预览',
			searches: '搜索',
			reactions: '表态',
			follows: '关注',
			annotations: '批注',
			uploads: '上传',
			ai: '使用 AI',
			other: '操作',
		})}`
		const wait = waitText(i18n, count(params, 'seconds'))
		return t(i18n)`${what}过于频繁，请 ${wait}后再试`
	},
	'quota.reached': (i18n, params) => {
		const max = count(params, 'max')
		const what = t(i18n)`${select(text(params, 'what'), {
			bots: '机器人账号',
			tokens: '访问令牌',
			webhooks: 'Webhook',
			scheduled: '待发布的定时内容',
			attachments: '附件',
			other: '项目',
		})}`
		return t(i18n)`最多只能有 ${max} 个${what}`
	},
	'upload.avatar_unreadable': (i18n) => t(i18n)`图片数据无法解析`,
	'upload.avatar_too_large': (i18n, params) => {
		const limit = text(params, 'limit')
		return t(i18n)`头像图片不能超过 ${limit}`
	},
	'upload.avatar_type': (i18n) => t(i18n)`头像仅支持 PNG、JPEG、WebP 或 GIF 图片`,
	'upload.file_unreadable': (i18n) => t(i18n)`文件内容无法解析`,
	'upload.file_too_large': (i18n, params) => {
		const limit = text(params, 'limit')
		return t(i18n)`附件大小不能超过 ${limit}`
	},
	'upload.image_mismatch': (i18n) => t(i18n)`图片文件内容与格式不符`,
	'upload.binary_text': (i18n) => t(i18n)`文本附件包含无效的二进制字符`,
	'upload.type_unsupported': (i18n, params) => {
		const types = new Intl.ListFormat(i18n.locale, { type: 'conjunction', style: 'narrow' }).format(
			text(params, 'types').split(','),
		)
		return t(i18n)`不支持的文件类型（支持 ${types}）`
	},
}

/** The field an error is about, as a noun for the error sentence. */
function fieldLabel(i18n: I18n, field: string): string {
	return t(i18n)`${select(field, {
		title: '标题',
		category_name: '版块名称',
		category_description: '版块简介',
		display_name: '昵称',
		search_query: '搜索词',
		content: '内容',
		slug: '标识',
		handle: '用户名',
		report_reason: '举报原因',
		ban_reason: '封禁原因',
		resolution_note: '处理备注',
		unban_note: '解封说明',
		collection_name: '收藏夹名称',
		collection_description: '收藏夹简介',
		poll_question: '投票问题',
		poll_option: '投票选项',
		annotation_quote: '引用原文',
		annotation_body: '批注内容',
		webhook_url: 'Webhook 地址',
		token_name: '令牌名称',
		other: '内容',
	})}`
}

function isErrorKey(key: unknown): key is ErrorKey {
	return typeof key === 'string' && Object.hasOwn(TEXT, key)
}

/**
 * The text of an API error in the visitor's language: by its key when this build knows it, else
 * the API's own (Chinese) message.
 */
export function apiErrorText(
	i18n: I18n,
	error: Readonly<{ key?: string | undefined; params?: ErrorParams | undefined; message: string }>,
): string {
	return isErrorKey(error.key) ? TEXT[error.key](i18n, error.params) : error.message
}

/**
 * The error text of a failed API response body read in the browser, or null when the body is not
 * an API error.
 */
export function apiErrorTextOfBody(i18n: I18n, body: unknown): string | null {
	if (typeof body !== 'object' || body === null || !('error' in body)) return null
	const error: unknown = body.error
	if (typeof error !== 'object' || error === null) return null
	if (!('message' in error) || typeof error.message !== 'string') return null
	const params: unknown = 'params' in error ? error.params : undefined
	return apiErrorText(i18n, {
		key: 'key' in error && typeof error.key === 'string' ? error.key : undefined,
		params: isParams(params) ? params : undefined,
		message: error.message,
	})
}

function isParams(value: unknown): value is ErrorParams {
	return (
		typeof value === 'object' &&
		value !== null &&
		Object.values(value).every((entry) => typeof entry === 'string' || typeof entry === 'number')
	)
}

// What went wrong, as data. An error carries a stable `key` and its `params`; the Chinese
// `message` is only the fallback for a client that does not know the key (older or third-party
// clients). The web app words every key itself, in the visitor's language
// (apps/web/app/lib/api-errors.ts), and a test keeps both in step.

export const ENTITY_NAMES = [
	'category',
	'user',
	'post',
	'thread',
	'floor',
	'report',
	'notification',
	'file',
	'conversation',
	'message',
	'tag',
	'collection',
	'poll',
	'annotation',
	'fork',
	'bounty',
	'capsule',
	'scheduled_post',
	'token',
	'webhook',
	'plugin',
	'bot',
] as const
export type EntityName = (typeof ENTITY_NAMES)[number]

export const FIELD_NAMES = [
	'title',
	'category_name',
	'category_description',
	'display_name',
	'search_query',
	'content',
	'slug',
	'handle',
	'report_reason',
	'ban_reason',
	'resolution_note',
	'unban_note',
	'collection_name',
	'collection_description',
	'poll_question',
	'poll_option',
	'annotation_quote',
	'annotation_body',
	'webhook_url',
	'token_name',
] as const
export type FieldName = (typeof FIELD_NAMES)[number]

export const RATE_BUCKETS = [
	'threads',
	'replies',
	'edits',
	'logins',
	'signups',
	'resets',
	'messages',
	'reports',
	'previews',
	'searches',
	'reactions',
	'follows',
	'annotations',
	'uploads',
	'ai',
	'actions',
] as const
export type RateBucket = (typeof RATE_BUCKETS)[number]

/** Things an account may only have so many of (`quota.reached`). */
export const QUOTA_NAMES = ['bots', 'tokens', 'webhooks', 'scheduled', 'attachments'] as const
export type QuotaName = (typeof QUOTA_NAMES)[number]

/** Every error key and the parameters it takes (`undefined`: none). */
export type ErrorSpecs = {
	// Request and session
	'auth.required': undefined
	'permission.denied': undefined
	'request.invalid': undefined
	'request.unparsable': undefined
	'request.method': undefined
	'request.cross_site': undefined
	'request.too_large': undefined
	'route.not_found': undefined
	'server.internal': undefined
	'login.unavailable': undefined
	'login.not_configured': undefined
	// Things that do not exist, text that does not fit
	'entity.not_found': { entity: EntityName }
	'field.not_text': { field: FieldName }
	'field.empty': { field: FieldName }
	'field.required': { field: FieldName }
	'field.bad_chars': { field: FieldName }
	'field.too_long': { field: FieldName; max: number }
	'handle.too_short': { min: number }
	'handle.format': undefined
	'handle.taken': undefined
	'slug.format': undefined
	'slug.derive_failed': undefined
	'position.not_integer': undefined
	'role.unknown': undefined
	'role.id_invalid': undefined
	'role.id_taken': undefined
	'role.name_invalid': undefined
	'role.weight_invalid': { min: number; max: number }
	'role.weight_taken': undefined
	'role.parent_invalid': undefined
	'role.color_invalid': undefined
	'role.built_in': undefined
	'role.implied': undefined
	'role.outranked': undefined
	'role.grant_unheld': undefined
	'role.last_admin': undefined
	'role.admin_lockout': undefined
	'role.expiry_invalid': undefined
	'permission.node_invalid': undefined
	'account.invalid_subject': undefined
	// Local accounts (email and password)
	'account.email_invalid': undefined
	'account.email_taken': undefined
	'account.password_short': { min: number }
	'account.password_long': { max: number }
	'account.credentials': undefined
	'account.registration_closed': undefined
	'account.reset_invalid': undefined
	'account.reset_unavailable': undefined
	'account.password_wrong': undefined
	'account.verify_invalid': undefined
	'account.disabled': undefined
	// Search
	'search.disabled': undefined
	'search.unavailable': undefined
	// Categories and threads
	'category.slug_taken': undefined
	'category.stream_undeletable': undefined
	'category.not_empty': undefined
	'category.kind_changed': undefined
	'category.slug_anonymous': undefined
	'thread.note_no_title': undefined
	'thread.note_untitled': undefined
	'thread.convert_needs_title': undefined
	'thread.topic_not_to_stream': undefined
	'thread.locked': undefined
	'thread.move_exposes': undefined
	'post.opening_undeletable': undefined
	'post.edited_meanwhile': undefined
	// Following, solved answers
	'follow.self': undefined
	// Messages
	'messages.self': undefined
	'messages.closed': undefined
	'messages.blocked': undefined
	'messages.members_max': { max: number }
	'solved.not_allowed': undefined
	'solved.note': undefined
	'solved.opening': undefined
	'collections.limit': { max: number }
	'collections.full': { max: number }
	'collections.follow_own': undefined
	'polls.not_author': undefined
	'polls.too_late': { minutes: number }
	'polls.exists': undefined
	'polls.options': { min: number; max: number }
	'polls.option_duplicate': undefined
	'polls.deadline': { days: number }
	'polls.closed': undefined
	'polls.choices': undefined
	'polls.voters_hidden': undefined
	'reactions.useful_off': undefined
	// Section C extensions
	'annotations.quote_mismatch': undefined
	'wiki.opening_only': undefined
	'trust.links_locked': { minLevel: number }
	'bounty.insufficient_points': { required: number; balance: number }
	'bounty.already_exists': undefined
	'bounty.not_open': undefined
	'bounty.invalid_amount': { min: number; max: number }
	'bounty.anonymous': undefined
	'schedule.in_past': undefined
	'schedule.too_far': { days: number }
	'capsule.already_exists': undefined
	'capsule.locked_edit': undefined
	'anonymous.disabled': undefined
	'anonymous.unavailable': undefined
	'activitypub.disabled': undefined
	'activitypub.blocked_domain': undefined
	'activitypub.remote_error': undefined
	'ai.unavailable': undefined
	'feature.disabled': undefined
	// Moderation
	'ban.cannot_post': undefined
	'ban.cannot_act': undefined
	/** `until`: an ISO time, or empty for a permanent ban. */
	'ban.cannot_sign_in': { until: string }
	'ban.self': undefined
	'ban.admin': undefined
	'ban.outranked': undefined
	'ban.duration': undefined
	'content.banned_words': undefined
	'report.no_target': undefined
	'report.self': undefined
	'report.duplicate': undefined
	'report.bad_status': undefined
	'report.handled': undefined
	'report.undeletable': undefined
	// The plugin market's review desk
	'market.outdated': undefined
	'market.range_invalid': undefined
	'market.version_invalid': undefined
	// Rate limits: `seconds` is how long to wait, rounded up
	'rate.limited': { bucket: RateBucket; seconds: number }
	'quota.reached': { what: QuotaName; max: number }
	// Uploads: `limit` is a ready size such as "5 MiB"; `types` is comma separated
	'upload.avatar_unreadable': undefined
	'upload.avatar_too_large': { limit: string }
	'upload.avatar_type': undefined
	'upload.file_unreadable': undefined
	'upload.file_too_large': { limit: string }
	'upload.image_mismatch': undefined
	'upload.binary_text': undefined
	'upload.type_unsupported': { types: string }
}

export type ErrorKey = keyof ErrorSpecs
export type ErrorParams = Readonly<Record<string, string | number>>

export type ErrorArgs<K extends ErrorKey> = ErrorSpecs[K] extends undefined
	? []
	: [params: ErrorSpecs[K]]

/** A key with its parameters and the Chinese fallback text. */
export type ErrorDetail = Readonly<{ key: ErrorKey; params?: ErrorParams; message: string }>

const ENTITY_TEXT: Readonly<Record<EntityName, string>> = {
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
}

const FIELD_TEXT: Readonly<Record<FieldName, string>> = {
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
}

const BUCKET_TEXT: Readonly<Record<RateBucket, string>> = {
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
	actions: '操作',
}

const QUOTA_TEXT: Readonly<Record<QuotaName, string>> = {
	bots: '机器人账号',
	tokens: '访问令牌',
	webhooks: 'Webhook',
	scheduled: '待发布的定时内容',
	attachments: '附件',
}

/** "30 秒" / "5 分钟" / "2 小时", rounded up. */
function waitText(seconds: number): string {
	if (seconds < 60) return `${seconds} 秒`
	const minutes = Math.ceil(seconds / 60)
	if (minutes < 60) return `${minutes} 分钟`
	return `${Math.ceil(minutes / 60)} 小时`
}

type Texts = { [K in ErrorKey]: (params: ErrorSpecs[K]) => string }

/** The Chinese fallback of every key. */
export const ERROR_TEXT: Texts = {
	'auth.required': () => '请先登录',
	'permission.denied': () => '没有权限执行此操作',
	'request.invalid': () => '请求参数无效',
	'request.unparsable': () => '请求内容无法解析',
	'request.method': () => '请求方法不支持',
	'request.cross_site': () => '不允许跨站请求',
	'request.too_large': () => '提交的内容过大',
	'route.not_found': () => '接口不存在',
	'server.internal': () => '服务器内部错误',
	'login.unavailable': () => '登录服务暂时不可用，请稍后再试',
	'login.not_configured': () => '登录尚未配置',
	'entity.not_found': ({ entity }) => `${ENTITY_TEXT[entity]}不存在`,
	'field.not_text': ({ field }) => `${FIELD_TEXT[field]}必须是文本`,
	'field.empty': ({ field }) => `${FIELD_TEXT[field]}不能为空`,
	'field.required': ({ field }) => `请填写${FIELD_TEXT[field]}`,
	'field.bad_chars': ({ field }) => `${FIELD_TEXT[field]}包含不允许的字符`,
	'field.too_long': ({ field, max }) => `${FIELD_TEXT[field]}不能超过 ${max} 个字符`,
	'handle.too_short': ({ min }) => `用户名至少需要 ${min} 个字符`,
	'handle.format': () =>
		'用户名需以小写字母开头，只能包含小写字母、数字、连字符和下划线，且不能以符号结尾',
	'handle.taken': () => '用户名已被使用',
	'slug.format': () => '标识只能包含小写字母、数字和连字符',
	'slug.derive_failed': () => '无法从名称生成标识，请手动填写',
	'position.not_integer': () => '排序必须是整数',
	'role.unknown': () => '未知的角色',
	'role.id_invalid': () =>
		'角色标识需以小写字母开头，只能包含小写字母、数字和连字符（2–32 个字符）',
	'role.id_taken': () => '角色标识已被使用',
	'role.name_invalid': () => '角色名称不能为空，且不能超过 32 个字符',
	'role.weight_invalid': ({ min, max }) => `权重必须是 ${min} 到 ${max} 之间的整数`,
	'role.weight_taken': () => '已有角色使用这个权重',
	'role.parent_invalid': () => '继承的角色不存在，或会形成循环继承',
	'role.color_invalid': () => '颜色必须是 #rrggbb 格式',
	'role.built_in': () => '内置角色不能这样修改',
	'role.implied': () => '游客和成员是自动拥有的角色，不能手动分配',
	'role.outranked': () => '只能管理权重低于你的角色和账号',
	'role.grant_unheld': () => '只能授予你自己拥有的权限',
	'role.last_admin': () => '不能移除最后一位管理员',
	'role.admin_lockout': () => '这样改会让管理员失去后台或角色管理权限，未保存',
	'role.expiry_invalid': () => '到期时间必须晚于现在',
	'permission.node_invalid': () => '权限节点格式无效',
	'account.invalid_subject': () => '无效的账号标识',
	'account.email_invalid': () => '邮箱地址无效',
	'account.email_taken': () => '这个邮箱已经注册过了',
	'account.password_short': ({ min }) => `密码至少需要 ${min} 个字符`,
	'account.password_long': ({ max }) => `密码不能超过 ${max} 个字符`,
	'account.credentials': () => '邮箱或密码不对',
	'account.registration_closed': () => '本站暂不开放注册',
	'account.reset_invalid': () => '重设链接无效或已过期，请重新申请',
	'account.reset_unavailable': () => '本站没有配置邮件，不能通过邮箱重设密码，请联系管理员',
	'account.password_wrong': () => '当前密码不对',
	'account.verify_invalid': () => '验证链接无效或已过期，请重新发送',
	'account.disabled': () => '邮箱密码登录已停用',
	'search.disabled': () => '搜索服务未启用',
	'search.unavailable': () => '搜索服务暂时不可用',
	'category.slug_taken': () => '版块标识已被使用',
	'category.stream_undeletable': () => '动态版块不能删除',
	'category.not_empty': () => '版块内已有主题，不能删除',
	'category.kind_changed': () => '版块类型已变化，请重试',
	'category.slug_anonymous': () => '匿名设置按标识登记了这个版块，请先在匿名设置里移除它再改标识',
	'thread.note_no_title': () => '动态不需要标题',
	'thread.note_untitled': () => '动态没有标题',
	'thread.convert_needs_title': () => '转为主题帖需要一个标题',
	'thread.topic_not_to_stream': () => '主题帖不能移到动态里',
	'thread.locked': () => '主题已锁定，不能回复',
	'thread.move_exposes': () => '能看到目标版块的人更多，只有版主可以这样移动主题',
	'post.opening_undeletable': () => '主楼不能单独删除，请删除整个主题',
	'post.edited_meanwhile': () => '这条帖子在你编辑期间被改过，请核对后再保存',
	'follow.self': () => '不能关注自己',
	'messages.self': () => '不能给自己发私信',
	'messages.closed': () => '对方不接收你的私信',
	'messages.blocked': () => '你已屏蔽对方，解除屏蔽后才能发私信',
	'messages.members_max': ({ max }) => `群聊最多 ${max} 人`,
	'solved.not_allowed': () => '只有楼主或版主可以采纳答案',
	'solved.note': () => '动态不能采纳答案',
	'solved.opening': () => '主楼不能被采纳为答案',
	'collections.limit': ({ max }) => `最多创建 ${max} 个收藏夹`,
	'collections.full': ({ max }) => `一个收藏夹最多收 ${max} 个帖子`,
	'collections.follow_own': () => '不能关注自己的收藏夹',
	'polls.not_author': () => '只有楼主可以添加投票',
	'polls.too_late': ({ minutes }) => `发帖 ${minutes} 分钟后不能再添加投票`,
	'polls.exists': () => '这个帖子已经有投票了',
	'polls.options': ({ min, max }) => `投票需要 ${min} 到 ${max} 个选项`,
	'polls.option_duplicate': () => '投票选项不能重复',
	'polls.deadline': ({ days }) => `截止时间要在 ${days} 天以内`,
	'polls.closed': () => '投票已经截止',
	'polls.choices': () => '选择的选项不对',
	'polls.voters_hidden': () => '这个投票不公开投票人',
	'reactions.useful_off': () => '这个版块没有开启「有用」',
	'annotations.quote_mismatch': () => '选中的文本与原帖内容不匹配',
	'wiki.opening_only': () => '只有主楼可以设为 Wiki 协作楼',
	'trust.links_locked': ({ minLevel }) => `需要达到信任等级 TL${minLevel} 后才能发送外部链接`,
	'bounty.insufficient_points': ({ required, balance }) =>
		`积分不足（需要 ${required} 积分，当前可用 ${balance} 积分）`,
	'bounty.already_exists': () => '这个主题已经发起过悬赏了',
	'bounty.not_open': () => '该悬赏已结束或已取消',
	'bounty.invalid_amount': ({ min, max }) => `悬赏积分需在 ${min} 到 ${max} 之间`,
	'bounty.anonymous': () => '匿名主题不支持悬赏',
	'schedule.in_past': () => '计划时间必须晚于当前时间',
	'schedule.too_far': ({ days }) => `计划时间不能超过 ${days} 天后`,
	'capsule.already_exists': () => '这个帖子已经封存为时间胶囊了',
	'capsule.locked_edit': () => '时间胶囊在解锁前不能编辑正文',
	'anonymous.unavailable': () => '这个版块默认匿名，但匿名功能现在不可用，请稍后再发',
	'anonymous.disabled': () => '当前不允许将已有主题切换为匿名树洞',
	'activitypub.disabled': () => '联邦功能（ActivityPub）当前未启用',
	'activitypub.blocked_domain': () => '该联邦域名已被屏蔽',
	'activitypub.remote_error': () => '无法解析或访问远程联邦账号',
	'ai.unavailable': () => 'AI 模型服务尚未配置或暂不可用',
	'feature.disabled': () => '该功能当前未启用',
	'ban.cannot_post': () => '账号已被封禁，无法发帖或编辑内容',
	'ban.cannot_act': () => '账号已被封禁，无法执行此操作',
	'ban.cannot_sign_in': ({ until }) =>
		until ? `账号已封禁至 ${until}，无法登录` : '账号已被永久封禁，无法登录',
	'ban.self': () => '不能封禁自己',
	'ban.admin': () => '不能封禁管理员',
	'ban.outranked': () => '只能封禁角色权重低于你的账号',
	'ban.duration': () => '封禁时长必须大于 0',
	'content.banned_words': () => '内容包含违禁词，请修改后再提交',
	'report.no_target': () => '缺少举报目标',
	'report.self': () => '不能举报自己发送的消息',
	'report.duplicate': () => '你已举报过该内容，正在等待处理',
	'report.bad_status': () => '无效的举报状态筛选',
	'report.handled': () => '这条举报已经被处理过了',
	'report.undeletable': () => '私信内容不能由审核队列删除',
	'market.outdated': () => '这一项已经被处理过了，请刷新页面',
	'market.range_invalid': () => '受影响的版本不是有效的 semver 范围，例如 <1.2.3',
	'market.version_invalid': () => '修复版本不是有效的 semver 版本号，例如 1.2.3',
	'rate.limited': ({ bucket, seconds }) =>
		`${BUCKET_TEXT[bucket]}太频繁了，请 ${waitText(seconds)}后再试`,
	'quota.reached': ({ what, max }) => `最多只能有 ${max} 个${QUOTA_TEXT[what]}`,
	'upload.avatar_unreadable': () => '图片数据无法解析',
	'upload.avatar_too_large': ({ limit }) => `头像图片不能超过 ${limit}`,
	'upload.avatar_type': () => '头像仅支持 PNG、JPEG、WebP 或 GIF 图片',
	'upload.file_unreadable': () => '文件内容无法解析',
	'upload.file_too_large': ({ limit }) => `附件大小不能超过 ${limit}`,
	'upload.image_mismatch': () => '图片文件内容与格式不符',
	'upload.binary_text': () => '文本附件包含无效的二进制字符',
	'upload.type_unsupported': ({ types }) =>
		`不支持的文件类型（支持 ${types.split(',').join('、')}）`,
}

/** An error key with its parameters and fallback text: `errorDetail('entity.not_found', { entity: 'user' })`. */
export function errorDetail<K extends ErrorKey>(key: K, ...args: ErrorArgs<K>): ErrorDetail {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `args` holds exactly what ErrorSpecs[K] asks for: nothing, or the params.
	const params = args[0] as ErrorSpecs[K]
	const text: (params: ErrorSpecs[K]) => string = ERROR_TEXT[key]
	return params === undefined
		? { key, message: text(params) }
		: { key, params, message: text(params) }
}

/** A failure of `code` for `key`: `failure('not_found', 'entity.not_found', { entity: 'user' })`. */
export function failure<C extends string, K extends ErrorKey>(
	code: C,
	key: K,
	...args: ErrorArgs<K>
): Readonly<{ code: C; message: string; key: K; params?: ErrorParams }> {
	const detail = errorDetail(key, ...args)
	return detail.params === undefined
		? { code, message: detail.message, key }
		: { code, message: detail.message, key, params: detail.params }
}

/** The same, from an `ErrorDetail` already made (what the validators return). */
export function failureOf<C extends string>(
	code: C,
	detail: ErrorDetail,
): Readonly<{ code: C; message: string; key: ErrorKey; params?: ErrorParams }> {
	return detail.params === undefined
		? { code, message: detail.message, key: detail.key }
		: { code, message: detail.message, key: detail.key, params: detail.params }
}

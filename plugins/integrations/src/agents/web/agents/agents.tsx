import {
	isRecord,
	type PostDto,
	type ThreadDto,
	type UserDto,
	type UserProfileDto,
} from '@pluxum/domain'
import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useThread, useViewer } from '@pluxum/sdk/web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	Bot,
	Check,
	CircleCheck,
	Copy,
	KeyRound,
	Languages,
	Plus,
	Search,
	Sparkles,
	Trash2,
	Webhook,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import {
	Button,
	FormError,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	NativeSelect,
	ConfirmDialog,
	DialogModal,
	StageLink,
	type MenuItem,
} from '@pluxum/ui'
import { getForumJson, postExtJson } from '@pluxum/ui'

const EXT_ID = 'forum-agents'
const ALL_TOKEN_SCOPES = ['read', 'write', 'mcp'] as const
const WEBHOOK_EVENTS = [
	'thread.created',
	'thread.updated',
	'thread.deleted',
	'post.created',
	'post.updated',
	'post.deleted',
	'*',
] as const

type BotEntry = Readonly<{
	userId: string
	ownerId: string
	handle: string
	displayName: string
	description: string
	modelLabel: string
	createdAt: string
}>

type TokenEntry = Readonly<{
	id: string
	userId: string
	name: string
	tokenPrefix: string
	scopes: string[]
	lastUsedAt: string | null
	revokedAt: string | null
	createdAt: string
}>

type WebhookEntry = Readonly<{
	id: string
	url: string
	events: string[]
	enabled: boolean
	createdAt: string
}>

type SimilarThread = Readonly<{
	id: string
	ref: string
	title: string
	categoryName: string
	categorySlug: string
	replyCount: number
	solved: boolean
	createdAt: string
}>

function parseBot(raw: unknown): BotEntry | null {
	if (
		!isRecord(raw) ||
		typeof raw.userId !== 'string' ||
		typeof raw.ownerId !== 'string' ||
		typeof raw.handle !== 'string' ||
		typeof raw.displayName !== 'string' ||
		typeof raw.description !== 'string' ||
		typeof raw.modelLabel !== 'string' ||
		typeof raw.createdAt !== 'string'
	) {
		return null
	}
	return {
		userId: raw.userId,
		ownerId: raw.ownerId,
		handle: raw.handle,
		displayName: raw.displayName,
		description: raw.description,
		modelLabel: raw.modelLabel,
		createdAt: raw.createdAt,
	}
}

function parseToken(raw: unknown): TokenEntry | null {
	if (
		!isRecord(raw) ||
		typeof raw.id !== 'string' ||
		typeof raw.userId !== 'string' ||
		typeof raw.name !== 'string' ||
		typeof raw.tokenPrefix !== 'string' ||
		!Array.isArray(raw.scopes) ||
		typeof raw.createdAt !== 'string'
	) {
		return null
	}
	return {
		id: raw.id,
		userId: raw.userId,
		name: raw.name,
		tokenPrefix: raw.tokenPrefix,
		scopes: raw.scopes.filter((s): s is string => typeof s === 'string'),
		lastUsedAt: typeof raw.lastUsedAt === 'string' ? raw.lastUsedAt : null,
		revokedAt: typeof raw.revokedAt === 'string' ? raw.revokedAt : null,
		createdAt: raw.createdAt,
	}
}

function parseWebhook(raw: unknown): WebhookEntry | null {
	if (
		!isRecord(raw) ||
		typeof raw.id !== 'string' ||
		typeof raw.url !== 'string' ||
		!Array.isArray(raw.events) ||
		typeof raw.enabled !== 'boolean' ||
		typeof raw.createdAt !== 'string'
	) {
		return null
	}
	return {
		id: raw.id,
		url: raw.url,
		events: raw.events.filter((e): e is string => typeof e === 'string'),
		enabled: raw.enabled,
		createdAt: raw.createdAt,
	}
}

function parseSimilarList(raw: unknown): SimilarThread[] {
	if (!isRecord(raw) || !Array.isArray(raw.items)) return []
	return raw.items.flatMap((entry: unknown) =>
		isRecord(entry) &&
		typeof entry.id === 'string' &&
		typeof entry.ref === 'string' &&
		typeof entry.title === 'string' &&
		typeof entry.categoryName === 'string' &&
		typeof entry.categorySlug === 'string' &&
		typeof entry.replyCount === 'number' &&
		typeof entry.solved === 'boolean' &&
		typeof entry.createdAt === 'string'
			? [
					{
						id: entry.id,
						ref: entry.ref,
						title: entry.title,
						categoryName: entry.categoryName,
						categorySlug: entry.categorySlug,
						replyCount: entry.replyCount,
						solved: entry.solved,
						createdAt: entry.createdAt,
					},
				]
			: [],
	)
}

const postAgentAction = (i18n: I18n, action: string, input: unknown): Promise<unknown> =>
	postExtJson(EXT_ID, action, input, { i18n })

function SecretReveal({
	label,
	secret,
	onDismiss,
}: Readonly<{ label: string; secret: string; onDismiss: () => void }>) {
	const [copied, setCopied] = useState(false)
	useEffect(() => {
		if (!copied) return undefined
		const id = window.setTimeout(() => setCopied(false), 2000)
		return () => window.clearTimeout(id)
	}, [copied])
	return (
		<div className="border-accent bg-panel animate-notice-in flex flex-col gap-1.5 rounded-[2px] border p-2.5">
			<div className="flex items-center justify-between gap-2 text-meta">
				<span className="text-ink-strong font-bold">{label}</span>
				<Button size="sm" tone="ghost" onPress={onDismiss}>
					<Trans>收起</Trans>
				</Button>
			</div>
			<div className="flex items-center gap-2">
				<code className="bg-page border-line text-ink-strong min-w-0 flex-1 overflow-x-auto rounded-[2px] border px-2 py-1 text-meta">
					{secret}
				</code>
				<Button
					size="sm"
					tone="secondary"
					onPress={() => {
						if (typeof navigator.clipboard?.writeText !== 'function') return
						void (async () => {
							try {
								await navigator.clipboard.writeText(secret)
								setCopied(true)
							} catch {
								// Clipboard write denied or unavailable.
							}
						})()
					}}
				>
					{copied ? <Check aria-hidden /> : <Copy aria-hidden />}
					{copied ? <Trans>已复制</Trans> : <Trans>复制</Trans>}
				</Button>
			</div>
		</div>
	)
}

/** `user.header`: identifies Bot accounts with an accent badge and optional model label. */
export function BotBadge({ user, compact }: { user: UserDto; compact: boolean }) {
	const ext = user.ext?.[EXT_ID]
	if (!isRecord(ext) || ext.bot !== true) return null
	const model =
		typeof ext.modelLabel === 'string' && ext.modelLabel.trim() !== ''
			? ext.modelLabel.trim()
			: null

	return (
		<Tag tone="accent" icon={Bot}>
			{!compact && model !== null ? (
				<MetaList as="span" className="gap-x-1.5">
					<span>
						<Trans>Bot</Trans>
					</span>
					<span className="font-normal opacity-80">{model}</span>
				</MetaList>
			) : (
				<Trans>Bot</Trans>
			)}
		</Tag>
	)
}

type AgentFeatures = Readonly<{
	aiAssist: boolean
	similarThreads: boolean
	bots: boolean
	tokens: boolean
	mcp: boolean
	webhooks: boolean
}>

function parseFeatures(raw: unknown): AgentFeatures | null {
	if (!isRecord(raw)) return null
	if (
		typeof raw.aiAssist !== 'boolean' ||
		typeof raw.similarThreads !== 'boolean' ||
		typeof raw.bots !== 'boolean' ||
		typeof raw.tokens !== 'boolean' ||
		typeof raw.mcp !== 'boolean' ||
		typeof raw.webhooks !== 'boolean'
	) {
		return null
	}
	return {
		aiAssist: raw.aiAssist,
		similarThreads: raw.similarThreads,
		bots: raw.bots,
		tokens: raw.tokens,
		mcp: raw.mcp,
		webhooks: raw.webhooks,
	}
}

/**
 * `user.profile.tabs` (own profile only): create AI Bots, manage Personal Access Tokens,
 * configure HMAC-SHA256 webhooks, and copy the MCP Streamable HTTP endpoint.
 */
export function AgentsSettingsTab({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()?.user ?? null
	const isSelf = viewer?.id === profile.user.id
	const queryClient = useQueryClient()

	const [botName, setBotName] = useState('')
	const [botModel, setBotModel] = useState('')
	const [botDesc, setBotDesc] = useState('')
	const [revealedSecret, setRevealedSecret] = useState<{ label: string; value: string } | null>(
		null,
	)

	const [tokenName, setTokenName] = useState('')
	const [tokenOwner, setTokenOwner] = useState('')
	const [tokenScopes, setTokenScopes] = useState<string[]>([...ALL_TOKEN_SCOPES])

	const [hookUrl, setHookUrl] = useState('')
	const [hookEvents, setHookEvents] = useState<string[]>(['thread.created', 'post.created'])
	const [mcpCopied, setMcpCopied] = useState(false)
	const [actionError, setActionError] = useState<string | undefined>(undefined)
	const [confirmRevokeToken, setConfirmRevokeToken] = useState<TokenEntry | null>(null)
	const [confirmDeleteHook, setConfirmDeleteHook] = useState<WebhookEntry | null>(null)

	useEffect(() => {
		if (!mcpCopied) return undefined
		const id = window.setTimeout(() => setMcpCopied(false), 2000)
		return () => window.clearTimeout(id)
	}, [mcpCopied])

	const featuresQuery = useQuery({
		queryKey: [EXT_ID, 'features'],
		queryFn: async ({ signal }) =>
			parseFeatures(await getForumJson(`/ext/${EXT_ID}/features`, signal)),
		enabled: isSelf,
	})
	const features = featuresQuery.data

	const botsQuery = useQuery({
		queryKey: [EXT_ID, 'bots'],
		queryFn: async ({ signal }) => {
			const raw = await getForumJson(`/ext/${EXT_ID}/list-bots`, signal)
			return isRecord(raw) && Array.isArray(raw.items)
				? raw.items.map(parseBot).filter((b): b is BotEntry => b !== null)
				: []
		},
		enabled: isSelf && features?.bots === true,
	})

	const tokensQuery = useQuery({
		queryKey: [EXT_ID, 'tokens'],
		queryFn: async ({ signal }) => {
			const raw = await getForumJson(`/ext/${EXT_ID}/list-tokens`, signal)
			return isRecord(raw) && Array.isArray(raw.items)
				? raw.items.map(parseToken).filter((item): item is TokenEntry => item !== null)
				: []
		},
		enabled: isSelf && features?.tokens === true,
	})

	const hooksQuery = useQuery({
		queryKey: [EXT_ID, 'webhooks'],
		queryFn: async ({ signal }) => {
			const raw = await getForumJson(`/ext/${EXT_ID}/list-webhooks`, signal)
			return isRecord(raw) && Array.isArray(raw.items)
				? raw.items.map(parseWebhook).filter((h): h is WebhookEntry => h !== null)
				: []
		},
		enabled: isSelf && features?.webhooks === true,
	})

	const createBotMutation = useMutation({
		mutationFn: (input: { displayName: string; modelLabel?: string; description?: string }) =>
			postAgentAction(i18n, 'create-bot', input),
		onSuccess: (data) => {
			setActionError(undefined)
			setBotName('')
			setBotModel('')
			setBotDesc('')
			if (isRecord(data) && typeof data.token === 'string') {
				setRevealedSecret({ label: t`新 Bot 初始访问令牌（仅显示一次）`, value: data.token })
			}
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'bots'] })
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'tokens'] })
		},
		onError: (err) => setActionError(err instanceof Error ? err.message : undefined),
	})

	const createTokenMutation = useMutation({
		mutationFn: (input: { name: string; botUserId?: string; scopes: string[] }) =>
			postAgentAction(i18n, 'create-token', input),
		onSuccess: (data) => {
			setActionError(undefined)
			setTokenName('')
			if (isRecord(data) && typeof data.token === 'string') {
				setRevealedSecret({ label: t`个人访问令牌（仅显示一次）`, value: data.token })
			}
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'tokens'] })
		},
		onError: (err) => setActionError(err instanceof Error ? err.message : undefined),
	})

	const revokeTokenMutation = useMutation({
		mutationFn: (id: string) => postAgentAction(i18n, 'revoke-token', { id }),
		onSuccess: () => {
			setActionError(undefined)
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'tokens'] })
		},
		onError: (err) => setActionError(err instanceof Error ? err.message : undefined),
		onSettled: () => setConfirmRevokeToken(null),
	})

	const createHookMutation = useMutation({
		mutationFn: (input: { url: string; events: string[] }) =>
			postAgentAction(i18n, 'create-webhook', input),
		onSuccess: (data) => {
			setActionError(undefined)
			setHookUrl('')
			if (isRecord(data) && typeof data.secret === 'string') {
				setRevealedSecret({ label: t`Webhook 签名密钥（仅显示一次）`, value: data.secret })
			}
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'webhooks'] })
		},
		onError: (err) => setActionError(err instanceof Error ? err.message : undefined),
	})

	const deleteHookMutation = useMutation({
		mutationFn: (id: string) => postAgentAction(i18n, 'delete-webhook', { id }),
		onSuccess: () => {
			setActionError(undefined)
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'webhooks'] })
		},
		onError: (err) => setActionError(err instanceof Error ? err.message : undefined),
		onSettled: () => setConfirmDeleteHook(null),
	})

	if (!isSelf) return null
	if (featuresQuery.isLoading) {
		return (
			<section aria-labelledby="agents-settings-heading">
				<SectionLabel>
					<span id="agents-settings-heading">
						<Trans>开发者与 AI 接入</Trans>
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}
	const enabled = features ?? {
		aiAssist: true,
		similarThreads: true,
		bots: true,
		tokens: true,
		mcp: true,
		webhooks: true,
	}
	if (!enabled.mcp && !enabled.bots && !enabled.tokens && !enabled.webhooks) {
		return null
	}

	const bots = botsQuery.data ?? []
	const tokens = tokensQuery.data ?? []
	const hooks = hooksQuery.data ?? []
	const loadError =
		(enabled.bots && botsQuery.isError) ||
		(enabled.tokens && tokensQuery.isError) ||
		(enabled.webhooks && hooksQuery.isError)

	const toggleTokenScope = (scope: string) => {
		setTokenScopes((prev) => {
			if (prev.includes(scope)) {
				return prev.length > 1 ? prev.filter((s) => s !== scope) : prev
			}
			return [...prev, scope]
		})
	}

	const toggleHookEvent = (event: string) => {
		setHookEvents((prev) => {
			if (event === '*') return prev.includes('*') ? ['thread.created', 'post.created'] : ['*']
			const base = prev.filter((e) => e !== '*')
			if (base.includes(event)) {
				return base.length > 1 ? base.filter((e) => e !== event) : base
			}
			return [...base, event]
		})
	}

	return (
		<section aria-labelledby="agents-settings-heading">
			<SectionLabel>
				<span id="agents-settings-heading">
					<Trans>开发者与 AI 接入</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-5 px-4 py-3">
				<FormError message={actionError} />
				{loadError && (
					<div className="border-danger/40 bg-danger-soft flex flex-wrap items-center justify-between gap-2 rounded-[2px] border px-3 py-2 text-meta">
						<span className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]">
							<Trans>开发者配置加载失败，部分列表可能不完整。</Trans>
						</span>
						<Button
							size="sm"
							tone="secondary"
							onPress={() => {
								void botsQuery.refetch()
								void tokensQuery.refetch()
								void hooksQuery.refetch()
							}}
						>
							<Trans>重试</Trans>
						</Button>
					</div>
				)}

				{revealedSecret !== null && (
					<SecretReveal
						label={revealedSecret.label}
						secret={revealedSecret.value}
						onDismiss={() => setRevealedSecret(null)}
					/>
				)}

				{enabled.mcp && (
					<div className="bg-control/50 flex flex-col gap-1.5 rounded-[2px] p-2.5 text-meta">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-ink-strong font-bold">
								<Trans>MCP Streamable HTTP 接口</Trans>
							</span>
							<Button
								size="sm"
								tone="ghost"
								onPress={() => {
									if (typeof navigator.clipboard?.writeText !== 'function') return
									const fullUrl = `${window.location.origin}/api/forum/mcp`
									void (async () => {
										try {
											await navigator.clipboard.writeText(fullUrl)
											setMcpCopied(true)
										} catch {
											// Clipboard write denied or unavailable.
										}
									})()
								}}
							>
								{mcpCopied ? <Check aria-hidden /> : <Copy aria-hidden />}
								{mcpCopied ? <Trans>已复制</Trans> : <Trans>复制地址</Trans>}
							</Button>
						</div>
						<code className="text-ink break-all">POST /api/forum/mcp</code>
						<span className="text-ink-weak">
							{enabled.tokens ? (
								<Trans>
									使用下方生成的 plx_... 访问令牌作为 Bearer Token 即可调用发帖与搜索工具。
								</Trans>
							) : (
								<Trans>需启用访问令牌（PAT）并携带 plx_... Bearer Token 才可调用工具。</Trans>
							)}
						</span>
					</div>
				)}

				{enabled.bots && (
					<div className="border-line-soft flex flex-col gap-2.5 border-t pt-3 first:border-t-0 first:pt-0">
						<div className="text-ink-strong flex items-center gap-1.5 text-ui font-bold">
							<Bot aria-hidden size={15} />
							<Trans>AI Bot 账号</Trans>
						</div>
						<form
							onSubmit={(event) => {
								event.preventDefault()
								const name = botName.trim()
								if (!name) return
								createBotMutation.mutate({
									displayName: name,
									modelLabel: botModel.trim() || undefined,
									description: botDesc.trim() || undefined,
								})
							}}
							className="grid gap-2 md:grid-cols-[1fr_140px_1fr_auto]"
						>
							<input
								type="text"
								aria-label={t`Bot 名称`}
								value={botName}
								onChange={(e) => setBotName(e.target.value)}
								placeholder={t`Bot 名称`}
								className="input w-full"
							/>
							<input
								type="text"
								aria-label={t`模型标签（可选）`}
								value={botModel}
								onChange={(e) => setBotModel(e.target.value)}
								placeholder={t`模型标签（可选）`}
								className="input w-full"
							/>
							<input
								type="text"
								aria-label={t`用途说明（可选）`}
								value={botDesc}
								onChange={(e) => setBotDesc(e.target.value)}
								placeholder={t`用途说明（可选）`}
								className="input w-full"
							/>
							<Button
								type="submit"
								size="md"
								tone="secondary"
								isDisabled={createBotMutation.isPending || botName.trim() === ''}
							>
								<Plus aria-hidden />
								<Trans>创建 Bot</Trans>
							</Button>
						</form>
						{bots.length > 0 && (
							<ul className="divide-y divide-line-soft text-meta">
								{bots.map((bot) => (
									<li
										key={bot.userId}
										className="flex flex-wrap items-center justify-between gap-2 py-1.5"
									>
										<div className="flex items-center gap-2">
											<span className="text-ink-strong font-bold">{bot.displayName}</span>
											<code className="text-ink-weak">@{bot.handle}</code>
											{bot.modelLabel && <Tag tone="accent">{bot.modelLabel}</Tag>}
										</div>
										{bot.description && (
											<span className="text-ink-weak min-w-0 break-words">{bot.description}</span>
										)}
									</li>
								))}
							</ul>
						)}
					</div>
				)}

				{enabled.tokens && (
					<div className="border-line-soft flex flex-col gap-2.5 border-t pt-3 first:border-t-0 first:pt-0">
						<div className="text-ink-strong flex items-center gap-1.5 text-ui font-bold">
							<KeyRound aria-hidden size={15} />
							<Trans>个人访问令牌 (PAT)</Trans>
						</div>
						<form
							onSubmit={(event) => {
								event.preventDefault()
								const name = tokenName.trim()
								if (!name) return
								createTokenMutation.mutate({
									name,
									botUserId: tokenOwner || undefined,
									scopes: tokenScopes,
								})
							}}
							className="flex flex-col gap-2"
						>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="text"
									aria-label={t`令牌名称（如 CLI / MCP）`}
									value={tokenName}
									onChange={(e) => setTokenName(e.target.value)}
									placeholder={t`令牌名称（如 CLI / MCP）`}
									className="input min-w-0 basis-48 flex-1"
								/>
								{enabled.bots && bots.length > 0 && (
									<NativeSelect
										aria-label={t`令牌所属账号`}
										value={tokenOwner}
										onChange={(e) => setTokenOwner(e.target.value)}
										className="w-40"
									>
										<option value="">{t`我的账号`}</option>
										{bots.map((bot) => (
											<option key={bot.userId} value={bot.userId}>
												@{bot.handle}
											</option>
										))}
									</NativeSelect>
								)}
								<Button
									type="submit"
									size="md"
									tone="secondary"
									isPending={createTokenMutation.isPending}
									isDisabled={createTokenMutation.isPending || tokenName.trim() === ''}
								>
									<Plus aria-hidden />
									<Trans>生成令牌</Trans>
								</Button>
							</div>
							<div
								role="group"
								aria-label={t`令牌权限范围`}
								className="text-ink-weak flex flex-wrap items-center gap-3 text-meta"
							>
								<span>
									<Trans>权限范围：</Trans>
								</span>
								{ALL_TOKEN_SCOPES.map((scope) => (
									<label key={scope} className="inline-flex cursor-pointer items-center gap-1.5">
										<input
											type="checkbox"
											className="accent-accent size-3.5"
											checked={tokenScopes.includes(scope)}
											onChange={() => toggleTokenScope(scope)}
										/>
										<code className="text-ink">{scope}</code>
									</label>
								))}
							</div>
						</form>
						{tokens.length > 0 && (
							<ul className="divide-y divide-line-soft text-meta">
								{tokens.map((item) => (
									<li
										key={item.id}
										className="flex flex-wrap items-center justify-between gap-2 py-1.5"
									>
										<div className="flex flex-wrap items-center gap-2">
											<span className="text-ink-strong font-bold">{item.name}</span>
											<code className="text-ink-weak">{item.tokenPrefix}…</code>
											{item.scopes.map((scope) => (
												<Tag key={scope} tone="neutral">
													{scope}
												</Tag>
											))}
											{item.revokedAt !== null ? (
												<Tag tone="danger">
													<Trans>已吊销</Trans>
												</Tag>
											) : (
												<Tag tone="success">
													<Trans>有效</Trans>
												</Tag>
											)}
										</div>
										<div className="flex items-center gap-2">
											<Timestamp iso={item.createdAt} className="text-ink-weak" />
											{item.revokedAt === null && (
												<Button
													size="sm"
													tone="ghost"
													className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
													isPending={
														revokeTokenMutation.isPending &&
														revokeTokenMutation.variables === item.id
													}
													onPress={() => setConfirmRevokeToken(item)}
												>
													<Trans>吊销</Trans>
												</Button>
											)}
										</div>
									</li>
								))}
							</ul>
						)}
					</div>
				)}

				{enabled.webhooks && (
					<div className="border-line-soft flex flex-col gap-2.5 border-t pt-3 first:border-t-0 first:pt-0">
						<div className="text-ink-strong flex items-center gap-1.5 text-ui font-bold">
							<Webhook aria-hidden size={15} />
							<Trans>事件 Webhook</Trans>
						</div>
						<form
							onSubmit={(event) => {
								event.preventDefault()
								const url = hookUrl.trim()
								if (!url) return
								createHookMutation.mutate({ url, events: hookEvents })
							}}
							className="flex flex-col gap-2"
						>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="url"
									aria-label={t`Webhook 地址`}
									value={hookUrl}
									onChange={(e) => setHookUrl(e.target.value)}
									placeholder="https://hooks.example.com/pluxum"
									className="input min-w-0 basis-48 flex-1"
								/>
								<Button
									type="submit"
									size="md"
									tone="secondary"
									isPending={createHookMutation.isPending}
									isDisabled={createHookMutation.isPending || hookUrl.trim() === ''}
								>
									<Plus aria-hidden />
									<Trans>添加订阅</Trans>
								</Button>
							</div>
							<div
								role="group"
								aria-label={t`订阅事件`}
								className="text-ink-weak flex flex-wrap items-center gap-x-3 gap-y-1 text-meta"
							>
								<span>
									<Trans>订阅事件：</Trans>
								</span>
								{WEBHOOK_EVENTS.map((ev) => (
									<label key={ev} className="inline-flex cursor-pointer items-center gap-1.5">
										<input
											type="checkbox"
											className="accent-accent size-3.5"
											checked={hookEvents.includes(ev)}
											onChange={() => toggleHookEvent(ev)}
										/>
										<code className="text-ink">{ev === '*' ? t`全部 (*)` : ev}</code>
									</label>
								))}
							</div>
						</form>
						{hooks.length > 0 && (
							<ul className="divide-y divide-line-soft text-meta">
								{hooks.map((hook) => (
									<li
										key={hook.id}
										className="flex flex-wrap items-center justify-between gap-2 py-1.5"
									>
										<div className="flex min-w-0 items-center gap-2">
											<code className="text-ink truncate">{hook.url}</code>
											<Tag tone="neutral">{hook.events.join(', ')}</Tag>
										</div>
										<div className="flex items-center gap-1.5">
											<Button
												size="sm"
												tone="ghost"
												className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
												isPending={
													deleteHookMutation.isPending && deleteHookMutation.variables === hook.id
												}
												onPress={() => setConfirmDeleteHook(hook)}
											>
												<Trash2 aria-hidden />
												<Trans>删除</Trans>
											</Button>
										</div>
									</li>
								))}
							</ul>
						)}
					</div>
				)}
			</Panel>
			{(() => {
				const tokenLabel = confirmRevokeToken?.name ?? ''
				const hookTargetUrl = confirmDeleteHook?.url ?? ''
				return (
					<>
						<ConfirmDialog
							isOpen={confirmRevokeToken !== null}
							onOpenChange={(next) => {
								if (!next) setConfirmRevokeToken(null)
							}}
							title={t`吊销访问令牌「${tokenLabel}」？`}
							body={t`吊销后使用该令牌的 CLI / MCP 客户端将立即失效。`}
							confirmLabel={t`确认吊销`}
							isPending={revokeTokenMutation.isPending}
							error={revokeTokenMutation.error?.message}
							onConfirm={async () => {
								if (confirmRevokeToken !== null) {
									await revokeTokenMutation.mutateAsync(confirmRevokeToken.id)
								}
							}}
						/>
						<ConfirmDialog
							isOpen={confirmDeleteHook !== null}
							onOpenChange={(next) => {
								if (!next) setConfirmDeleteHook(null)
							}}
							title={t`删除 Webhook 订阅？`}
							body={hookTargetUrl}
							confirmLabel={t`确认删除`}
							isPending={deleteHookMutation.isPending}
							error={deleteHookMutation.error?.message}
							onConfirm={async () => {
								if (confirmDeleteHook !== null) {
									await deleteHookMutation.mutateAsync(confirmDeleteHook.id)
								}
							}}
						/>
					</>
				)
			})()}
		</section>
	)
}

/** `thread.sidebar`: on-demand thread summary (LLM or deterministic extractive fallback). */
export function ThreadSummarySidebar({ thread }: { thread: ThreadDto }) {
	const { t, i18n } = useLingui()
	const mutation = useMutation({
		mutationFn: async () => {
			const data = await postAgentAction(i18n, 'summarize', { threadId: thread.id })
			if (!isRecord(data) || typeof data.summary !== 'string') {
				throw new Error(tm(i18n)`生成摘要失败`)
			}
			return {
				summary: data.summary,
				source: data.source === 'llm' ? 'llm' : 'extractive',
				cached: data.cached === true,
			}
		},
	})

	if (thread.replyCount < 2 && !mutation.data && !mutation.isPending && !mutation.error) {
		return null
	}

	return (
		<section aria-label={t`AI 摘要`} className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<p className="section-label">
					<Trans>AI 摘要</Trans>
				</p>
				<Button
					size="sm"
					tone="ghost"
					isPending={mutation.isPending}
					onPress={() => mutation.mutate()}
				>
					<Sparkles aria-hidden />
					{mutation.isPending ? <Trans>总结中…</Trans> : <Trans>总结讨论</Trans>}
				</Button>
			</div>
			<FormError message={mutation.error?.message} />
			{mutation.data && (
				<div className="border-line-soft animate-notice-in flex flex-col gap-2 border-l-2 pl-2.5 text-meta">
					<p className="text-ink whitespace-pre-wrap">{mutation.data.summary}</p>
					<div className="text-ink-weak flex items-center justify-between text-meta">
						<span>
							{mutation.data.source === 'llm' ? (
								<Trans>来源：LLM 总结</Trans>
							) : (
								<Trans>来源：要点自动摘录</Trans>
							)}
						</span>
						{mutation.data.cached && <Trans>已缓存</Trans>}
					</div>
				</div>
			)}
		</section>
	)
}

/** `post.actions`: translates an individual post into the chosen target language, and offers mobile/narrow AI summary on post #1. */
export function TranslateAction({
	post,
	setMenuItems,
}: {
	post: PostDto
	setMenuItems: (items: readonly MenuItem[]) => void
}) {
	const { t, i18n } = useLingui()
	const context = useThread()
	const [open, setOpen] = useState(false)
	const [summaryOpen, setSummaryOpen] = useState(false)
	const [targetLang, setTargetLang] = useState('en')
	const [copiedTranslation, setCopiedTranslation] = useState(0)
	useEffect(() => {
		if (copiedTranslation === 0) return undefined
		const id = window.setTimeout(() => setCopiedTranslation(0), 1800)
		return () => window.clearTimeout(id)
	}, [copiedTranslation])
	const available = !post.deleted && post.body.trim() !== ''
	const canSummarize = post.number === 1 && context !== null && context.thread.replyCount >= 2

	const mutation = useMutation({
		mutationFn: async (lang: string) => {
			const data = await postAgentAction(i18n, 'translate', {
				postId: post.id,
				targetLang: lang,
			})
			if (!isRecord(data) || typeof data.translatedText !== 'string') {
				throw new Error(tm(i18n)`翻译失败`)
			}
			return data.translatedText
		},
	})

	const summaryMutation = useMutation({
		mutationFn: async (threadId: string) => {
			const data = await postAgentAction(i18n, 'summarize', { threadId })
			if (!isRecord(data) || typeof data.summary !== 'string') {
				throw new Error(tm(i18n)`生成摘要失败`)
			}
			return {
				summary: data.summary,
				source: data.source === 'llm' ? 'llm' : 'extractive',
				cached: data.cached === true,
			}
		},
	})

	const { reset: resetTranslate } = mutation
	const { mutate: runSummary } = summaryMutation

	useEffect(() => {
		const items = []
		if (available) {
			items.push({
				id: 'agents-translate',
				label: t`翻译`,
				onAction: () => {
					resetTranslate()
					setOpen(true)
				},
			})
		}
		if (canSummarize && context !== null) {
			const threadId = context.thread.id
			items.push({
				id: 'agents-summarize',
				label: t`AI 摘要`,
				onAction: () => {
					setSummaryOpen(true)
					runSummary(threadId)
				},
			})
		}
		setMenuItems(items)
		return () => setMenuItems([])
	}, [available, canSummarize, context, resetTranslate, runSummary, setMenuItems, t])

	if (!available && !canSummarize) return null

	return (
		<>
			{available && (
				<DialogModal
					isOpen={open}
					onOpenChange={setOpen}
					size="md"
					title={<Trans>翻译内容 (#{post.number})</Trans>}
					footerClassName={undefined}
					footer={
						<Button tone="ghost" onPress={() => setOpen(false)}>
							<Trans>关闭</Trans>
						</Button>
					}
				>
					<div className="flex flex-wrap items-center gap-2">
						<NativeSelect
							aria-label={t`目标语言`}
							value={targetLang}
							onChange={(e) => {
								setTargetLang(e.target.value)
								mutation.reset()
							}}
							className="w-40"
						>
							<option value="zh-CN">{t`简体中文`}</option>
							<option value="en">English</option>
							<option value="ja">日本語</option>
						</NativeSelect>
						<Button
							size="md"
							tone="primary"
							isPending={mutation.isPending}
							onPress={() => mutation.mutate(targetLang)}
						>
							<Languages aria-hidden />
							{mutation.isPending ? <Trans>翻译中…</Trans> : <Trans>开始翻译</Trans>}
						</Button>
					</div>
					<FormError message={mutation.error?.message} />
					{mutation.data && (
						<div className="border-line bg-control/50 text-ink animate-notice-in flex flex-col gap-2 rounded-[2px] border p-3 text-ui">
							<p className="whitespace-pre-wrap">{mutation.data}</p>
							<div className="flex justify-end">
								<Button
									size="sm"
									tone="ghost"
									onPress={() => {
										const text = mutation.data
										if (!text || typeof navigator.clipboard?.writeText !== 'function') return
										void (async () => {
											try {
												await navigator.clipboard.writeText(text)
												setCopiedTranslation((n) => n + 1)
											} catch {
												// Clipboard write denied or unavailable.
											}
										})()
									}}
								>
									{copiedTranslation > 0 ? <Check aria-hidden /> : <Copy aria-hidden />}
									{copiedTranslation > 0 ? <Trans>已复制</Trans> : <Trans>复制译文</Trans>}
								</Button>
							</div>
						</div>
					)}
				</DialogModal>
			)}
			{canSummarize && context !== null && (
				<DialogModal
					isOpen={summaryOpen}
					onOpenChange={setSummaryOpen}
					size="md"
					title={<Trans>AI 摘要</Trans>}
					footer={
						<>
							<Button
								tone="secondary"
								isPending={summaryMutation.isPending}
								onPress={() => summaryMutation.mutate(context.thread.id)}
							>
								<Sparkles aria-hidden />
								<Trans>重新生成</Trans>
							</Button>
							<Button tone="ghost" onPress={() => setSummaryOpen(false)}>
								<Trans>关闭</Trans>
							</Button>
						</>
					}
				>
					<FormError message={summaryMutation.error?.message} />
					{summaryMutation.isPending && (
						<p className="text-ink-weak text-meta">
							<Trans>总结中…</Trans>
						</p>
					)}
					{summaryMutation.data && (
						<div className="border-line bg-control/50 text-ink animate-notice-in flex flex-col gap-2 rounded-[2px] border p-3 text-ui">
							<p className="whitespace-pre-wrap">{summaryMutation.data.summary}</p>
							<div className="text-ink-weak flex items-center justify-between text-meta">
								<span>
									{summaryMutation.data.source === 'llm' ? (
										<Trans>来源：LLM 总结</Trans>
									) : (
										<Trans>来源：要点自动摘录</Trans>
									)}
								</span>
								{summaryMutation.data.cached && <Trans>已缓存</Trans>}
							</div>
						</div>
					)}
				</DialogModal>
			)}
		</>
	)
}

/** `composer.toolbar`: checks for similar or already-solved threads while drafting a new topic. */
export function SimilarThreadsHint({
	opening,
	openingKind,
}: {
	opening: boolean
	openingKind?: 'topic' | 'note'
}) {
	const { t } = useLingui()
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [submittedQuery, setSubmittedQuery] = useState('')

	const similarQuery = useQuery({
		queryKey: [EXT_ID, 'similar', submittedQuery],
		queryFn: async ({ signal }) =>
			parseSimilarList(
				await getForumJson(
					`/ext/${EXT_ID}/similar?query=${encodeURIComponent(submittedQuery)}&limit=8`,
					signal,
				),
			),
		enabled: open && submittedQuery.trim() !== '',
	})

	if (!opening || openingKind === 'note') return null

	return (
		<>
			<button
				type="button"
				className="button button--ghost button--sm text-ink-weak"
				onClick={() => {
					const titleEl = document.querySelector<HTMLInputElement>('input[name="title"]')
					const next = titleEl?.value.trim() ?? ''
					if (next) {
						setQuery(next)
						setSubmittedQuery(next)
					}
					setOpen(true)
				}}
			>
				<Search aria-hidden />
				<Trans>查重</Trans>
			</button>

			<DialogModal
				isOpen={open}
				onOpenChange={setOpen}
				size="md"
				title={<Trans>查找相似或已解决讨论</Trans>}
				footerClassName={undefined}
				footer={
					<Button tone="ghost" onPress={() => setOpen(false)}>
						<Trans>关闭</Trans>
					</Button>
				}
			>
				<form
					onSubmit={(event) => {
						event.preventDefault()
						setSubmittedQuery(query.trim())
					}}
					className="flex items-center gap-2"
				>
					<input
						type="text"
						aria-label={t`相似讨论关键词`}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t`输入关键词排查重复主题`}
						className="input min-w-0 flex-1"
					/>
					<Button
						type="submit"
						size="md"
						tone="primary"
						isPending={similarQuery.isFetching}
						isDisabled={query.trim() === ''}
					>
						<Trans>查找</Trans>
					</Button>
				</form>

				<FormError
					message={similarQuery.error instanceof Error ? similarQuery.error.message : undefined}
				/>

				{similarQuery.isFetching && (
					<p className="text-ink-weak text-meta">
						<Trans>查找中…</Trans>
					</p>
				)}

				{!similarQuery.isFetching &&
					similarQuery.data &&
					similarQuery.data.length === 0 &&
					submittedQuery !== '' && (
						<p className="text-ink-weak text-meta">
							<Trans>未找到相似讨论，可以放心发帖。</Trans>
						</p>
					)}

				{similarQuery.data && similarQuery.data.length > 0 && (
					<ul className="divide-y divide-line-soft">
						{similarQuery.data.map((item) => (
							<li
								key={item.id}
								className="flex flex-wrap items-center justify-between gap-2 py-2 text-ui"
							>
								<StageLink
									to={`/t/${item.ref}`}
									onClick={() => setOpen(false)}
									className="text-ink-strong hover:text-accent min-w-0 flex-1 truncate font-bold"
								>
									{item.title}
								</StageLink>
								<div className="flex shrink-0 items-center gap-2 text-meta">
									{item.solved && (
										<Tag tone="success" icon={CircleCheck}>
											<Trans>已解决</Trans>
										</Tag>
									)}
									<span className="text-ink-weak">{item.categoryName}</span>
									<span className="text-ink-weak tabular-nums">
										<Trans>{item.replyCount} 回复</Trans>
									</span>
								</div>
							</li>
						))}
					</ul>
				)}
			</DialogModal>
		</>
	)
}

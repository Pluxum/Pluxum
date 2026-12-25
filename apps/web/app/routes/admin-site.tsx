import type {
	AdminBrandAssetDto,
	AdminCategoryDto,
	BrandAssetKind,
	CategoryI18n,
} from '@pluxum/domain'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useRef, useState } from 'react'
import { useRouteLoaderData } from 'react-router'

import type { Route } from './+types/admin-site'
import {
	equalI18n,
	localizedCategoryName,
	LocalizedFieldsEditor,
	normalizeI18nPayload,
} from '../components/admin/localized-fields'
import { ROW, Rows } from '../components/admin/rows'
import { LeaveGuard } from '../components/leave-guard'
import { StageLink } from '../components/stage/stage'
import {
	Button,
	IconButton,
	FormError,
	MetaItem,
	MetaList,
	SectionLabel,
	ConfirmDialog,
} from '@pluxum/ui'
import { useAdminChange } from '../lib/admin'
import { forumApi, orThrow } from '../lib/forum-api.server'
import type { loader as rootLoader } from '../root'

export async function loader({ request }: Route.LoaderArgs) {
	const [brand, categories] = await Promise.all([
		forumApi.adminBrand(request),
		forumApi.adminCategories(request),
	])
	return { brand: orThrow(brand), categories: orThrow(categories) }
}

export default function AdminSiteRoute({ loaderData }: Route.ComponentProps) {
	return (
		<div className="flex flex-col gap-8">
			<Brand assets={loaderData.brand} />
			<Categories categories={loaderData.categories} />
		</div>
	)
}

const BRAND_NAMES: Readonly<Record<BrandAssetKind, MessageDescriptor>> = {
	logo: msg`标志`,
	icon: msg`站点图标`,
	social: msg`分享图`,
}

const TYPE_NAMES: Readonly<Record<string, string>> = {
	'image/png': 'PNG',
	'image/jpeg': 'JPEG',
	'image/webp': 'WebP',
	'image/gif': 'GIF',
	'image/svg+xml': 'SVG',
	'image/x-icon': 'ICO',
}

function Brand({ assets }: { assets: readonly AdminBrandAssetDto[] }) {
	return (
		<section>
			<SectionLabel>
				<Trans>品牌</Trans>
			</SectionLabel>
			<Rows>
				{assets.map((asset) => (
					<BrandRow key={asset.kind} asset={asset} />
				))}
			</Rows>
		</section>
	)
}

function BrandRow({ asset }: { asset: AdminBrandAssetDto }) {
	const { t, i18n } = useLingui()
	const change = useAdminChange()
	const input = useRef<HTMLInputElement>(null)
	const name = i18n._(BRAND_NAMES[asset.kind])
	const types = asset.accept.map((type) => TYPE_NAMES[type] ?? type).join(' / ')
	const limit = Math.round(asset.maxBytes / 1024)
	return (
		<li className={ROW}>
			<div className="flex h-12 w-20 shrink-0 items-center justify-center">
				{asset.url === null ? (
					<span className="text-ink-faint text-meta">
						<Trans>默认</Trans>
					</span>
				) : (
					<img src={asset.url} alt="" className="max-h-full max-w-full object-contain" />
				)}
			</div>
			<div className="min-w-0 flex-1">
				<p className="text-ink-strong font-bold">{name}</p>
				<p className="text-ink-faint text-micro">{t`${types}，不超过 ${limit} KB`}</p>
			</div>
			<div className="flex gap-1">
				<input
					ref={input}
					type="file"
					hidden
					accept={asset.accept.join(',')}
					aria-label={name}
					onChange={(event) => {
						const file = event.currentTarget.files?.[0]
						event.currentTarget.value = ''
						if (file) void change.send('upload', 'PUT', `/admin/brand/${asset.kind}`, file)
					}}
				/>
				<Button
					size="sm"
					tone="secondary"
					isPending={change.pending === 'upload'}
					onPress={() => input.current?.click()}
				>
					<Trans>上传</Trans>
				</Button>
				{asset.url !== null && (
					<Button
						size="sm"
						tone="ghost"
						isPending={change.pending === 'remove'}
						onPress={() => void change.send('remove', 'DELETE', `/admin/brand/${asset.kind}`)}
					>
						<Trans>恢复默认</Trans>
					</Button>
				)}
			</div>
			{change.error !== undefined && (
				<div className="basis-full">
					<FormError message={change.error} />
				</div>
			)}
		</li>
	)
}

function Categories({ categories }: { categories: readonly AdminCategoryDto[] }) {
	const { t, i18n } = useLingui()
	const root = useRouteLoaderData<typeof rootLoader>('root')
	const can = root?.meta?.viewer.can
	const manage = can?.manageCategories === true
	const boards = categories.filter((category) => category.kind === 'board')
	const change = useAdminChange()
	// A category's id, `new` for the form of a new one, or nothing.
	const [editing, setEditing] = useState<string | null>(null)
	const [removing, setRemoving] = useState<AdminCategoryDto | null>(null)
	const removingName = removing === null ? '' : localizedCategoryName(removing, i18n.locale)

	return (
		<section>
			<SectionLabel
				actions={
					manage ? (
						<Button size="sm" tone="secondary" onPress={() => setEditing('new')}>
							<Trans>新建版块</Trans>
						</Button>
					) : undefined
				}
			>
				<Trans>版块</Trans>
			</SectionLabel>
			<FormError message={change.error} />
			{editing === 'new' && (
				<div className="bg-panel mb-2 rounded-[2px] p-3">
					<CategoryForm onClose={() => setEditing(null)} />
				</div>
			)}
			<Rows empty={t`暂无版块`}>
				{categories.map((category) => {
					const index = boards.indexOf(category)
					const name = localizedCategoryName(category, i18n.locale)
					const threads = category.threadCount
					const posts = category.postCount
					const overrides = category.overrides
					const scoped = category.scopedMembers
					if (editing === category.id) {
						return (
							<li key={category.id} className="p-3">
								<CategoryForm category={category} onClose={() => setEditing(null)} />
							</li>
						)
					}
					return (
						<li key={category.id} className={ROW}>
							<div className="min-w-0 flex-1 basis-56">
								<p className="flex min-w-0 items-baseline gap-2">
									<span className="text-ink-strong truncate font-bold">{name}</span>
									<span className="text-ink-faint truncate text-micro">/{category.slug}</span>
								</p>
								<MetaList className="text-meta">
									<MetaItem tone="tertiary">{t`${threads} 主题`}</MetaItem>
									<MetaItem tone="tertiary">{t`${posts} 帖子`}</MetaItem>
									{overrides > 0 && (
										<MetaItem tone="tertiary">{t`${overrides} 项权限覆盖`}</MetaItem>
									)}
									{scoped > 0 && <MetaItem tone="tertiary">{t`${scoped} 位分区成员`}</MetaItem>}
								</MetaList>
							</div>
							<div className="flex items-center gap-1">
								{manage && index !== -1 && (
									<>
										<IconButton
											size="sm"
											label={t`上移 ${name}`}
											isDisabled={index === 0 || change.pending !== null}
											onPress={() =>
												void change.send('move', 'POST', `/admin/categories/${category.id}/move`, {
													direction: 'up',
												})
											}
										>
											<ArrowUp aria-hidden />
										</IconButton>
										<IconButton
											size="sm"
											label={t`下移 ${name}`}
											isDisabled={index === boards.length - 1 || change.pending !== null}
											onPress={() =>
												void change.send('move', 'POST', `/admin/categories/${category.id}/move`, {
													direction: 'down',
												})
											}
										>
											<ArrowDown aria-hidden />
										</IconButton>
									</>
								)}
								{can?.manageRoles === true && (
									<StageLink
										to={`/admin/site/categories/${category.id}`}
										className="button button--ghost button--sm"
									>
										<Trans>权限</Trans>
									</StageLink>
								)}
								{manage && (
									<>
										<Button size="sm" tone="ghost" onPress={() => setEditing(category.id)}>
											<Trans>编辑</Trans>
										</Button>
										{/* Only a category that never held a thread can go; the stream never. */}
										{threads === 0 && category.kind === 'board' && (
											<Button size="sm" tone="ghost" onPress={() => setRemoving(category)}>
												<Trans>删除</Trans>
											</Button>
										)}
									</>
								)}
							</div>
						</li>
					)
				})}
			</Rows>
			<ConfirmDialog
				isOpen={removing !== null}
				onOpenChange={(open) => {
					if (!open) setRemoving(null)
				}}
				title={t`删除版块「${removingName}」？`}
				confirmLabel={t`删除`}
				onConfirm={async () => {
					if (removing !== null) {
						await change.sendOrThrow('delete', 'DELETE', `/categories/${removing.id}`)
					}
				}}
			/>
		</section>
	)
}

function CategoryForm({ category, onClose }: { category?: AdminCategoryDto; onClose: () => void }) {
	const { t } = useLingui()
	const limits = useRouteLoaderData<typeof rootLoader>('root')?.meta?.limits
	const change = useAdminChange()
	const [name, setName] = useState(category?.name ?? '')
	const [slug, setSlug] = useState(category?.slug ?? '')
	const [description, setDescription] = useState(category?.description ?? '')
	const [i18nMap, setI18nMap] = useState<CategoryI18n>(category?.i18n ?? {})
	const dirty =
		name !== (category?.name ?? '') ||
		slug !== (category?.slug ?? '') ||
		description !== (category?.description ?? '') ||
		!equalI18n(i18nMap, category?.i18n ?? {})

	const save = async (event: React.FormEvent) => {
		event.preventDefault()
		const cleanedI18n = normalizeI18nPayload(i18nMap)
		const body = {
			name,
			description,
			i18n: cleanedI18n,
			...(slug.trim() === '' ? {} : { slug: slug.trim() }),
		}
		const result =
			category === undefined
				? await change.send('save', 'POST', '/categories', body)
				: await change.send('save', 'PATCH', `/categories/${category.id}`, body)
		if (result.ok) onClose()
	}

	return (
		<form onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
			<LeaveGuard dirty={dirty && change.pending === null} onDiscard={onClose} />
			<div className="flex flex-wrap gap-3">
				<label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
					<span className="text-ink-weak text-meta">
						<Trans>名称</Trans>
					</span>
					<input
						required
						autoFocus
						maxLength={limits?.categoryNameMax}
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
						placeholder={t`综合讨论`}
						className="input w-full"
					/>
				</label>
				<label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
					<span className="text-ink-weak text-meta">
						<Trans>标识（地址）</Trans>
					</span>
					<input
						value={slug}
						onChange={(event) => setSlug(event.currentTarget.value)}
						placeholder="general"
						className="input w-full"
					/>
					<span className="text-ink-faint text-micro">
						{category !== undefined ? (
							<Trans>修改标识会导致旧 /c/ 链接失效</Trans>
						) : /[^ -~]/.test(name) && slug.trim() === '' ? (
							<Trans>中文名称无法自动生成标识，请填写英文或数字</Trans>
						) : (
							<Trans>仅支持小写字母、数字和连字符</Trans>
						)}
					</span>
				</label>
			</div>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>简介</Trans>
				</span>
				<input
					value={description}
					onChange={(event) => setDescription(event.currentTarget.value)}
					placeholder={t`版块简介`}
					className="input w-full"
				/>
			</label>
			<LocalizedFieldsEditor
				value={i18nMap}
				onChange={setI18nMap}
				fields={['name', 'description']}
				nameMax={limits?.categoryNameMax}
				descriptionMax={200}
			/>
			<FormError message={change.error} />
			<div className="flex justify-end gap-2">
				<Button size="sm" tone="ghost" type="button" onPress={onClose}>
					<Trans>取消</Trans>
				</Button>
				<Button size="sm" tone="primary" type="submit" isPending={change.pending === 'save'}>
					<Trans>保存</Trans>
				</Button>
			</div>
		</form>
	)
}

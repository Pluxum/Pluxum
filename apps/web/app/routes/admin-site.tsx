import type { AdminBrandAssetDto, BrandAssetKind } from '@pluxum/domain'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import { data, useRevalidator } from 'react-router'

import type { Route } from './+types/admin-site'
import { ModuleConfig } from '../components/admin/module-config'
import { savePluginConfigDraft } from '../components/admin/plugin-config-form'
import { ROW, Rows } from '../components/admin/rows'
import { AdminSudoPanel, useAdminSudo } from '../components/admin/sudo-panel'
import { LeaveGuard } from '../components/leave-guard'
import { Button, FormError, Notice, Panel, SectionLabel } from '@pluxum/ui'
import { useAdminChange } from '../lib/admin'
import { CORE_MODULE } from '../lib/admin-modules'
import {
	fetchAdminRuntimeJson,
	type AdminPluginsResponse,
	type AdminSudoStatus,
} from '../lib/admin-p4'
import { forumApi, orThrow } from '../lib/forum-api.server'
import { keepNoticeAcrossReload, takeReloadNotice } from '../lib/reload-notice'

export async function loader({ request }: Route.LoaderArgs) {
	const [brand, plugins, sudo] = await Promise.all([
		forumApi.adminBrand(request),
		fetchAdminRuntimeJson<AdminPluginsResponse>(request, '/admin/plugins'),
		fetchAdminRuntimeJson<AdminSudoStatus>(request, '/admin/sudo'),
	])
	const core = plugins.ok
		? plugins.value.plugins.find((plugin) => plugin.id === CORE_MODULE)
		: undefined
	if (!core) throw data('Not Found', { status: 404 })
	return {
		brand: orThrow(brand),
		core,
		sudo: sudo.ok ? sudo.value : { active: false, remainingMs: 0 },
		sudoCallback: new URL(request.url).searchParams.get('sudo'),
	}
}

export default function AdminSiteRoute({ loaderData }: Route.ComponentProps) {
	const { core, brand, sudo, sudoCallback } = loaderData
	const { t } = useLingui()
	const revalidator = useRevalidator()
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	const draftGetterRef = useRef<(() => Record<string, unknown>) | null>(null)
	const leaving = useRef(false)
	const [dirty, setDirty] = useState(false)
	const [saved, setSaved] = useState<string>()

	useEffect(() => {
		adminSudo.setBeforeOidc(() => {
			if (draftGetterRef.current) savePluginConfigDraft(core.id, draftGetterRef.current())
		})
		return () => adminSudo.setBeforeOidc(null)
	}, [adminSudo, core.id])

	useEffect(() => {
		const notice = takeReloadNotice()
		// oxlint-disable-next-line react/set-state-in-effect -- session storage is only there after hydration; runs once.
		if (notice?.pluginId === core.id) setSaved(notice.message)
	}, [core.id])

	const refresh = async (message: string) => {
		leaving.current = true
		try {
			await keepNoticeAcrossReload({ pluginId: core.id, message }, () => revalidator.revalidate())
		} finally {
			leaving.current = false
		}
		setSaved(message)
	}

	return (
		<div className="@container flex flex-col gap-6">
			<AdminSudoPanel sudo={adminSudo} quiet />
			{saved !== undefined && !dirty && <Notice tone="success">{saved}</Notice>}
			{/* Where there is room, the brand images float beside the settings. */}
			<div className="flex flex-col gap-6 @4xl:flex-row @4xl:items-start">
				<div className="@4xl:sticky @4xl:top-[calc(var(--h-pane-bar)+20px)] @4xl:order-2 @4xl:w-96 @4xl:shrink-0">
					<Brand assets={brand} />
				</div>
				<section className="min-w-0 flex-1">
					<SectionLabel>{t`设置`}</SectionLabel>
					<Panel className="border-line-soft border px-4 py-4">
						<ModuleConfig
							plugin={core}
							adminSudo={adminSudo}
							onSaved={refresh}
							onDirtyChange={setDirty}
							draftGetterRef={draftGetterRef}
						/>
					</Panel>
				</section>
			</div>
			<LeaveGuard
				dirty={dirty}
				released={leaving}
				onDiscard={() => setDirty(false)}
				leaves={({ currentLocation, nextLocation }) =>
					currentLocation.pathname !== nextLocation.pathname
				}
			/>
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

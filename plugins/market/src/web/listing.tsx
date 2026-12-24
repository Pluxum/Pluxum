import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { defineWebPluginPage, type WebPluginPageProps } from '@pluxum/sdk/web'
import {
	apiErrorTextOfBody,
	Button,
	Crumbs,
	FormError,
	Notice,
	PageHeader,
	PaneBar,
	Panel,
	SectionLabel,
	Tag,
	type TagTone,
	Timestamp,
} from '@pluxum/ui'
import { useState, type SubmitEvent } from 'react'

import type { ListingInfo, PackageStatus as PackageStatusResult } from '../contract.ts'
import { EXT_ID, type VersionStatus } from '../shared.ts'
import { CopyBlock } from './copy.tsx'

const WORKFLOW_FILE = '.github/workflows/market.yml'

export const listingPage = defineWebPluginPage<ListingInfo>({
	path: '/market/submit',
	nav: true,
	loader: async ({ api }) => ({
		title: msg`上架插件`,
		data: api.orThrow(await api.call<ListingInfo>(`/ext/${EXT_ID}/listing-info`)),
	}),
	component: ListingPage,
})

/** A workflow that asks the market at `origin` to list a package, or to take it off. */
export const workflowFor = (origin: string): string => `name: Pluxum market

on:
  workflow_dispatch:
    inputs:
      action:
        type: choice
        options: [register, withdraw]

permissions:
  contents: read
  id-token: write

jobs:
  market:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - env:
          MARKET: ${origin}
          ACTION: \${{ inputs.action }}
        run: |
          token=$(curl -sSf -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \\
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$MARKET" | jq -r .value)
          jq -n --arg token "$token" --arg package "$(jq -r .name package.json)" \\
            '{ package: $package, token: $token }' |
            curl -sS --fail-with-body -H 'content-type: application/json' --data @- \\
              "$MARKET/api/forum/ext/${EXT_ID}/$ACTION"
`

const STATUSES: Readonly<
	Record<VersionStatus, Readonly<{ label: MessageDescriptor; tone: TagTone }>>
> = {
	listed: { label: msg`已上架`, tone: 'success' },
	held: { label: msg`待审核`, tone: 'warning' },
	rejected: { label: msg`已拒绝`, tone: 'danger' },
	refused: { label: msg`已拦截`, tone: 'danger' },
	gone: { label: msg`已从 npm 移除`, tone: 'neutral' },
}

function StatusLookup() {
	const { t, i18n } = useLingui()
	const [name, setName] = useState('')
	const [busy, setBusy] = useState(false)
	const [found, setFound] = useState<PackageStatusResult>()
	const [error, setError] = useState<string>()

	const look = async (event: SubmitEvent<HTMLFormElement>) => {
		event.preventDefault()
		const wanted = name.trim()
		if (wanted === '' || busy) return
		setBusy(true)
		setFound(undefined)
		setError(undefined)
		try {
			const query = new URLSearchParams({ package: wanted })
			const response = await fetch(`/api/forum/ext/${EXT_ID}/package-status?${query}`, {
				headers: { accept: 'application/json' },
			})
			const body: unknown = await response.json().catch(() => null)
			if (response.status === 404) setError(t`未找到该包`)
			else if (!response.ok || body === null) {
				setError(apiErrorTextOfBody(i18n, body) ?? t`查询失败，请重试`)
			} else {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the market's own answer
				setFound(body as PackageStatusResult)
			}
		} catch {
			setError(t`网络错误，请重试`)
		} finally {
			setBusy(false)
		}
	}

	return (
		<section>
			<SectionLabel>
				<Trans>查询上架状态</Trans>
			</SectionLabel>
			<form className="flex gap-2" onSubmit={(event) => void look(event)}>
				<input
					value={name}
					onChange={(event) => setName(event.currentTarget.value)}
					maxLength={214}
					autoCapitalize="none"
					spellCheck={false}
					aria-label={t`npm 包名`}
					placeholder={t`npm 包名`}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border font-mono outline-none"
				/>
				<Button type="submit" tone="secondary" isPending={busy} isDisabled={name.trim() === ''}>
					<Trans>查询</Trans>
				</Button>
			</form>
			<div className="mt-3 empty:hidden">
				<FormError message={error} />
			</div>
			<div role="status">{found !== undefined && <StatusResult found={found} />}</div>
		</section>
	)
}

function StatusResult({ found }: { found: PackageStatusResult }) {
	const { i18n } = useLingui()
	return (
		<Panel className="mt-3">
			<div className="border-line-soft flex flex-wrap items-center gap-2 border-b px-4 py-2">
				<span className="text-ink-strong font-mono break-all">{found.package}</span>
				{found.status === 'withdrawn' && (
					<Tag>
						<Trans>已下架</Trans>
					</Tag>
				)}
			</div>
			<ul className="divide-line-soft divide-y">
				{found.versions.map((entry) => (
					<li key={entry.version} className="px-4 py-2">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-ink-strong">v{entry.version}</span>
							<Tag tone={STATUSES[entry.status].tone}>{i18n._(STATUSES[entry.status].label)}</Tag>
							{entry.reviewed && entry.status === 'listed' && (
								<Tag tone="success">
									<Trans>已审核</Trans>
								</Tag>
							)}
							{entry.publishedAt !== null && (
								<Timestamp iso={entry.publishedAt} className="text-ink-faint ml-auto text-micro" />
							)}
						</div>
						{entry.note !== null && entry.note !== '' && (
							<p className="mt-1 break-words whitespace-pre-wrap">{entry.note}</p>
						)}
					</li>
				))}
			</ul>
		</Panel>
	)
}

function ListingPage({ data }: WebPluginPageProps<ListingInfo>) {
	const { t } = useLingui()
	const crumbs = [{ label: t`插件市场`, to: '/market' }, { label: t`上架插件` }]
	return (
		<>
			<PaneBar>
				<Crumbs className="min-w-0 flex-1" items={crumbs} />
			</PaneBar>
			<Crumbs className="mb-2 lg:hidden" items={crumbs} />
			<PageHeader title={t`上架插件`} bar={false} />
			<div className="flex flex-col gap-5">
				<section>
					<SectionLabel>
						<Trans>条件</Trans>
					</SectionLabel>
					<Panel as="ul" className="flex list-disc flex-col gap-1 py-3 pr-4 pl-8">
						<li>
							<Trans>公开 GitHub 仓库，经 Actions 发布到 npm，带来源证明</Trans>
						</li>
						<li>
							<Trans>package.json 的 pluxum 字段写明 id 和 engine，id 先到先得</Trans>
						</li>
						<li>
							<Trans>声明用到的能力和联网地址</Trans>
						</li>
					</Panel>
				</section>
				<section>
					<SectionLabel>
						<Trans>步骤</Trans>
					</SectionLabel>
					{data.origin === null ? (
						<Notice tone="warning">
							<Trans>本站未设置公开地址，暂时不能上架。</Trans>
						</Notice>
					) : (
						<ol className="flex list-decimal flex-col gap-3 pl-5">
							<li>
								<p className="mb-2">
									<Trans>
										在仓库中新建{' '}
										<code className="font-mono break-all select-all">{WORKFLOW_FILE}</code>
									</Trans>
								</p>
								<CopyBlock text={workflowFor(data.origin)} label={<Trans>复制文件内容</Trans>} />
							</li>
							<li>
								<Trans>在 GitHub Actions 中运行 Pluxum market，选择 register</Trans>
							</li>
							<li>
								<Trans>看日志末行：held 待审核，listed 已上架，refused 或报错附原因</Trans>
							</li>
						</ol>
					)}
				</section>
				<StatusLookup />
				<section>
					<SectionLabel>
						<Trans>之后</Trans>
					</SectionLabel>
					<Panel as="ul" className="flex list-disc flex-col gap-1 py-3 pr-4 pl-8">
						<li>
							<Trans>首个版本人工审核，之后的版本自动收录</Trans>
						</li>
						<li>
							<Trans>新增能力或联网地址、更换仓库或发布账号时，需重新审核</Trans>
						</li>
						<li>
							<Trans>审核状态和拒绝理由可在上方查询</Trans>
						</li>
						<li>
							<Trans>下架：运行同一 workflow，选择 withdraw</Trans>
						</li>
					</Panel>
				</section>
			</div>
		</>
	)
}

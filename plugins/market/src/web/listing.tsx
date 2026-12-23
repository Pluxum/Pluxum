import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { defineWebPluginPage, type WebPluginPageProps } from '@pluxum/sdk/web'
import { Crumbs, Notice, PageHeader, Panel, SectionLabel } from '@pluxum/ui'

import type { ListingInfo } from '../contract.ts'
import { EXT_ID } from '../shared.ts'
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

function ListingPage({ data }: WebPluginPageProps<ListingInfo>) {
	const { t } = useLingui()
	return (
		<>
			<PageHeader title={t`上架插件`} />
			<Crumbs items={[{ label: t`插件市场`, to: '/market' }, { label: t`上架插件` }]} />
			<div className="flex flex-col gap-5">
				<section>
					<SectionLabel>
						<Trans>条件</Trans>
					</SectionLabel>
					<Panel as="ul" className="flex list-disc flex-col gap-1 py-3 pr-4 pl-8">
						<li>
							<Trans>
								插件已从公开的 GitHub 仓库用 Actions 发布到
								npm，并带有来源证明（可信发布会自动带上）。
							</Trans>
						</li>
						<li>
							<Trans>package.json 里有 pluxum 字段，写明 id 和 engine。插件 id 先到先得。</Trans>
						</li>
						<li>
							<Trans>如实声明用到的能力和联网地址。</Trans>
						</li>
					</Panel>
				</section>
				<section>
					<SectionLabel>
						<Trans>步骤</Trans>
					</SectionLabel>
					{data.origin === null ? (
						<Notice tone="warning">
							<Trans>这个站点还没有设置公开地址，暂时不能上架。</Trans>
						</Notice>
					) : (
						<ol className="flex list-decimal flex-col gap-3 pl-5">
							<li>
								<p className="mb-2">
									<Trans>
										把下面的文件存为仓库里的{' '}
										<code className="font-mono break-all select-all">{WORKFLOW_FILE}</code>。
									</Trans>
								</p>
								<CopyBlock text={workflowFor(data.origin)} label={<Trans>复制文件内容</Trans>} />
							</li>
							<li>
								<Trans>
									在 GitHub 的 Actions 页面打开 Pluxum market，点 Run workflow，选择 register。
								</Trans>
							</li>
							<li>
								<Trans>
									在运行日志的最后一行看结果：held 表示等待审核，listed 表示已上架，refused
									或报错会写明原因。
								</Trans>
							</li>
						</ol>
					)}
					<p className="text-ink-weak mt-3 text-meta">
						<Trans>市场凭 GitHub 签发的身份确认仓库是你的，不需要账号或密钥。</Trans>
					</p>
				</section>
				<section>
					<SectionLabel>
						<Trans>之后</Trans>
					</SectionLabel>
					<Panel as="ul" className="flex list-disc flex-col gap-1 py-3 pr-4 pl-8">
						<li>
							<Trans>第一个版本由人审核。之后的版本发布到 npm 就会自动收录，不用再登记。</Trans>
						</li>
						<li>
							<Trans>
								新版本如果增加了能力或联网地址，或者换了仓库、换了发布账号，会先等人审核。
							</Trans>
						</li>
						<li>
							<Trans>被拒绝时，重新运行 workflow 能在日志里看到理由。改好后发布新版本即可。</Trans>
						</li>
						<li>
							<Trans>要下架，运行同一个 workflow，选择 withdraw。</Trans>
						</li>
					</Panel>
				</section>
			</div>
		</>
	)
}

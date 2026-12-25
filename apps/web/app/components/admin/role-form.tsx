import type { AdminRoleDto, AdminRolesDto, RoleI18n } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import { IMPLIED_ROLES, useAdminChange, useRoleName } from '../../lib/admin'
import { Button, FormError, ConfirmDialog, Notice } from '@pluxum/ui'
import { LeaveGuard } from '../leave-guard'
import { Check } from './fields'
import { equalI18n, LocalizedFieldsEditor, normalizeI18nPayload } from './localized-fields'

const COLORS = [
	'#e03131',
	'#e8590c',
	'#f08c00',
	'#2f9e44',
	'#0c8599',
	'#1971c2',
	'#6741d9',
	'#868e96',
] as const

/** The role and every role that inherits it, none of which it may inherit. */
function descendantsOf(roles: AdminRolesDto['roles'], rootId: string): Set<string> {
	const found = new Set([rootId])
	for (let grew = true; grew;) {
		grew = false
		for (const role of roles) {
			if (!found.has(role.id) && role.parents.some((parent) => found.has(parent))) {
				found.add(role.id)
				grew = true
			}
		}
	}
	return found
}

/**
 * A role's name and looks, and for a custom role its weight and parents. Without `role` it makes
 * a new one.
 */
export function RoleForm({
	view,
	role,
	onSaved,
	onCancel,
	onDeleted,
}: {
	view: AdminRolesDto
	role?: AdminRoleDto
	onSaved?: (roleId: string) => void
	onCancel?: () => void
	onDeleted?: () => void | Promise<void>
}) {
	const { t } = useLingui()
	const roleName = useRoleName()
	const change = useAdminChange()
	const [name, setName] = useState(role?.name ?? '')
	const [id, setId] = useState('')
	const [weight, setWeight] = useState(String(role?.weight ?? 100))
	const [parents, setParents] = useState<readonly string[]>(role?.parents ?? [])
	const [color, setColor] = useState<string | null>(role?.color ?? null)
	const [badge, setBadge] = useState(role?.badge ?? true)
	const [description, setDescription] = useState(role?.description ?? '')
	const [i18nMap, setI18nMap] = useState<RoleI18n>(role?.i18n ?? {})
	const [removing, setRemoving] = useState(false)
	const [savedNotice, setSavedNotice] = useState(false)
	const [weightError, setWeightError] = useState<string | undefined>()
	const builtIn = role?.builtIn === true
	const { min } = view.weightRange
	const { viewer } = view
	const max = Math.min(view.weightRange.max, viewer.maxWeight)
	const locked = role !== undefined && !viewer.editable.includes(role.id)
	const roleLabel = role === undefined ? '' : roleName(role.id)

	const excluded = role === undefined ? new Set<string>() : descendantsOf(view.roles, role.id)
	const eligible = view.roles.filter(
		(candidate) =>
			!IMPLIED_ROLES.has(candidate.id) &&
			!excluded.has(candidate.id) &&
			(viewer.assignable.includes(candidate.id) || role?.parents.includes(candidate.id) === true) &&
			candidate.weight <= Number(weight),
	)
	const overweightParents = view.roles.filter(
		(candidate) => parents.includes(candidate.id) && candidate.weight > Number(weight),
	)
	const parentOptions = [
		...eligible,
		...overweightParents.filter((item) => !eligible.some((e) => e.id === item.id)),
	]
	const dirty =
		name !== (role?.name ?? '') ||
		description !== (role?.description ?? '') ||
		!equalI18n(i18nMap, role?.i18n ?? {}) ||
		color !== (role?.color ?? null) ||
		badge !== (role?.badge ?? true) ||
		(!builtIn &&
			(Number(weight) !== (role?.weight ?? 100) ||
				JSON.stringify(parents) !== JSON.stringify(role?.parents ?? [])))

	const save = async (event: React.FormEvent) => {
		event.preventDefault()
		if (!builtIn && overweightParents.length > 0) {
			setWeightError(t`请先取消勾选权重高于当前值的父角色，或调高当前权重。`)
			return
		}
		setWeightError(undefined)
		setSavedNotice(false)
		const fields = {
			name,
			description,
			i18n: normalizeI18nPayload(i18nMap),
			color,
			badge,
			...(builtIn
				? {}
				: {
						weight: Number(weight),
						parents,
					}),
		}
		const result =
			role === undefined
				? await change.send('save', 'POST', '/admin/roles', {
						...fields,
						...(id.trim() === '' ? {} : { id: id.trim() }),
					})
				: await change.send('save', 'PATCH', `/admin/roles/${encodeURIComponent(role.id)}`, fields)
		if (!result.ok) return
		setSavedNotice(true)
		// The API answers with the role it saved.
		const saved = result.value
		if (typeof saved === 'object' && saved !== null && 'id' in saved) {
			onSaved?.(String(saved.id))
		}
	}

	return (
		<form onSubmit={(event) => void save(event)} className="flex max-w-xl flex-col gap-3">
			{locked && (
				<Notice>
					<Trans>这个角色的权重不低于你，你只能查看</Trans>
				</Notice>
			)}
			<fieldset disabled={locked} className="contents">
				<label className="flex flex-col gap-1">
					<span className="label">
						<Trans>名称</Trans>
					</span>
					<input
						required
						autoFocus={role === undefined}
						maxLength={64}
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
						className="input w-full"
					/>
				</label>
				{role === undefined && (
					<label className="flex flex-col gap-1">
						<span className="label">
							<Trans>标识（留空自动生成）</Trans>
						</span>
						<input
							maxLength={32}
							pattern="[a-z][a-z0-9\-]{1,31}"
							title={t`小写字母开头，只含小写字母、数字和连字符`}
							value={id}
							onChange={(event) => setId(event.currentTarget.value)}
							className="input w-full font-mono"
						/>
					</label>
				)}
				{!builtIn && (
					<>
						<label className="flex flex-col gap-1">
							<span className="label">
								<Trans>权重（100 成员 / 500 版主 / 1000 管理员）</Trans>
							</span>
							<input
								type="number"
								required
								min={min}
								max={max}
								value={weight}
								onChange={(event) => setWeight(event.currentTarget.value)}
								className="input w-32"
							/>
						</label>
						{parentOptions.length > 0 && (
							<fieldset>
								<legend className="label">
									<Trans>继承自</Trans>
								</legend>
								<div className="flex flex-wrap gap-x-4 gap-y-1">
									{parentOptions.map((candidate) => {
										const tooHigh = candidate.weight > Number(weight)
										return (
											<span key={candidate.id} className={tooHigh ? 'text-warning' : undefined}>
												<Check
													label={
														tooHigh
															? t`${roleName(candidate.id)}（权重过高，需取消或调高权重）`
															: roleName(candidate.id)
													}
													checked={parents.includes(candidate.id)}
													onChange={(checked) => {
														setWeightError(undefined)
														setParents(
															checked
																? [...parents, candidate.id]
																: parents.filter((parent) => parent !== candidate.id),
														)
													}}
												/>
											</span>
										)
									})}
								</div>
							</fieldset>
						)}
					</>
				)}
				<fieldset>
					<legend className="label mb-1">
						<Trans>颜色</Trans>
					</legend>
					<div className="flex flex-wrap items-center gap-1.5">
						<Button
							size="sm"
							type="button"
							tone={color === null ? 'secondary' : 'ghost'}
							aria-pressed={color === null}
							onPress={() => setColor(null)}
						>
							<Trans>默认</Trans>
						</Button>
						{[...new Set([...COLORS, ...(color === null ? [] : [color])])].map((swatch) => (
							<button
								key={swatch}
								type="button"
								aria-label={swatch}
								aria-pressed={color === swatch}
								onClick={() => setColor(swatch)}
								className={`size-6 cursor-pointer rounded-[2px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--c-accent)] ${
									color === swatch ? 'ring-ink-strong ring-2' : ''
								}`}
								style={{ backgroundColor: swatch }}
							/>
						))}
					</div>
				</fieldset>
				<Check label={t`在用户名旁显示徽章`} checked={badge} onChange={setBadge} />
				<label className="flex flex-col gap-1">
					<span className="label">
						<Trans>说明</Trans>
					</span>
					<input
						maxLength={400}
						value={description}
						onChange={(event) => setDescription(event.currentTarget.value)}
						className="input w-full"
					/>
				</label>
				<LocalizedFieldsEditor
					value={i18nMap}
					onChange={setI18nMap}
					fields={['name', 'description']}
					nameMax={32}
					descriptionMax={200}
					disabled={locked}
				/>
				<FormError message={weightError ?? change.error} />
				{savedNotice && (
					<Notice tone="success">
						<Trans>已保存</Trans>
					</Notice>
				)}
				<LeaveGuard
					dirty={dirty}
					onDiscard={() => {
						setName(role?.name ?? '')
						setDescription(role?.description ?? '')
						setI18nMap(role?.i18n ?? {})
						setColor(role?.color ?? null)
						setBadge(role?.badge ?? true)
						setWeight(String(role?.weight ?? 100))
						setParents(role?.parents ?? [])
						setWeightError(undefined)
					}}
				/>
			</fieldset>
			{!locked && (
				<div className="flex items-center justify-end gap-2">
					{role !== undefined && !builtIn && (
						<Button
							type="button"
							tone="ghost"
							className="mr-auto"
							onPress={() => setRemoving(true)}
						>
							<Trans>删除角色</Trans>
						</Button>
					)}
					{onCancel !== undefined && (
						<Button type="button" tone="ghost" onPress={onCancel}>
							<Trans>取消</Trans>
						</Button>
					)}
					<Button type="submit" tone="primary" isPending={change.pending === 'save'}>
						{role === undefined ? t`创建` : t`保存`}
					</Button>
				</div>
			)}
			{role !== undefined && (
				<ConfirmDialog
					isOpen={removing}
					onOpenChange={setRemoving}
					title={t`删除角色「${roleLabel}」？`}
					body={t`持有它的账号会失去这个角色。`}
					confirmLabel={t`删除`}
					onConfirm={() =>
						change.sendOrThrow(
							'delete',
							'DELETE',
							`/admin/roles/${encodeURIComponent(role.id)}`,
							undefined,
							onDeleted,
						)
					}
				/>
			)}
		</form>
	)
}

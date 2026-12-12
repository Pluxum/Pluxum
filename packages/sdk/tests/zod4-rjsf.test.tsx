// @vitest-environment happy-dom
import { Button, Description, Input, Label, Switch, TextField } from '@heroui/react'
import { schemaToJsonSchema, type ConfigSchema, type UiMeta } from '@pluxum/sdk'
import Form from '@rjsf/core'
import type {
	ArrayFieldTemplateProps,
	FieldTemplateProps,
	RJSFSchema,
	RegistryWidgetsType,
	WidgetProps,
} from '@rjsf/utils'
import validator from '@rjsf/validator-ajv8'
import { createElement, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

function uiMetaOf(schema: unknown): UiMeta | undefined {
	if (typeof schema !== 'object' || schema === null) return undefined
	const raw: unknown = Reflect.get(schema, 'x-ui')
	if (typeof raw !== 'object' || raw === null) return undefined
	return raw
}

function HeroTextWidget(props: WidgetProps) {
	const meta = uiMetaOf(props.schema)
	const inputType =
		meta?.widget === 'password'
			? 'password'
			: props.schema.type === 'integer' || props.schema.type === 'number'
				? 'number'
				: 'text'
	return createElement(
		TextField,
		{
			name: props.id,
			value: props.value === undefined || props.value === null ? '' : String(props.value),
			isDisabled: props.disabled || props.readonly,
			isRequired: props.required,
			onChange: (next: string) => {
				if (inputType === 'number') {
					props.onChange(next === '' ? undefined : Number(next))
				} else {
					props.onChange(next)
				}
			},
		},
		createElement(Label, null, props.label),
		createElement(Input, {
			id: props.id,
			type: inputType,
			placeholder: meta?.placeholder,
			step: meta?.step,
		}),
		props.schema.description ? createElement(Description, null, props.schema.description) : null,
	)
}

function HeroCheckboxWidget(props: WidgetProps) {
	return createElement(
		Switch,
		{
			id: props.id,
			isSelected: Boolean(props.value),
			isDisabled: props.disabled || props.readonly,
			onChange: (checked: boolean) => props.onChange(checked),
		},
		createElement(Switch.Control, null, createElement(Switch.Thumb, null)),
		createElement(Label, null, props.label),
	)
}

function HeroSelectWidget(props: WidgetProps) {
	const enumOptions = props.options.enumOptions ?? []
	const meta = uiMetaOf(props.schema)
	return createElement(
		'div',
		{ 'data-testid': `select-${props.id}` },
		createElement('label', { htmlFor: props.id }, props.label),
		createElement(
			'select',
			{
				id: props.id,
				value: props.value === undefined ? '' : String(props.value),
				disabled: props.disabled || props.readonly,
				onChange: (event: { target: { value: string } }) => props.onChange(event.target.value),
			},
			enumOptions.map((option) =>
				createElement(
					'option',
					{ key: String(option.value), value: String(option.value) },
					meta?.enumLabels?.[String(option.value)] ?? option.label,
				),
			),
		),
	)
}

function HeroFieldTemplate(props: FieldTemplateProps) {
	if (props.hidden) return createElement('div', { hidden: true }, props.children)
	return createElement(
		'div',
		{ className: props.classNames, 'data-field-id': props.id },
		props.children,
		props.rawErrors && props.rawErrors.length > 0
			? createElement('p', { role: 'alert' }, props.rawErrors.join('; '))
			: null,
	)
}

function HeroArrayFieldTemplate(props: ArrayFieldTemplateProps) {
	const meta = uiMetaOf(props.schema)
	return createElement(
		'fieldset',
		{ 'data-array-id': props.fieldPathId.$id },
		props.title ? createElement('legend', null, props.title) : null,
		props.items.map((item, index) =>
			createElement(
				'div',
				{ key: item.key ?? String(index), 'data-array-item': String(index) },
				meta?.itemLabel ? createElement('strong', null, `${meta.itemLabel} #${index + 1}`) : null,
				item,
			),
		),
		props.canAdd
			? createElement(
					'div',
					{ 'data-add-for': props.fieldPathId.$id },
					createElement(
						Button,
						{
							type: 'button',
							onPress: () => props.onAddClick(),
						},
						meta?.addLabel ?? '添加',
					),
				)
			: null,
	)
}

const heroWidgets: RegistryWidgetsType = {
	TextWidget: HeroTextWidget,
	URLWidget: HeroTextWidget,
	PasswordWidget: HeroTextWidget,
	EmailWidget: HeroTextWidget,
	UpDownWidget: HeroTextWidget,
	CheckboxWidget: HeroCheckboxWidget,
	SelectWidget: HeroSelectWidget,
}

function isCredentialFreeRedisUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return (
			(url.protocol === 'redis:' || url.protocol === 'rediss:') &&
			url.username === '' &&
			url.password === '' &&
			(url.pathname === '' || url.pathname === '/') &&
			url.search === '' &&
			url.hash === ''
		)
	} catch {
		return false
	}
}

const RedisConnectionConfig = z.object({
	id: z
		.string()
		.regex(/^[a-z][a-z0-9-]{0,63}$/)
		.meta({ title: '连接 ID', description: '其他插件按这个名字取连接，例如 session' }),
	url: z
		.url()
		.refine(isCredentialFreeRedisUrl, 'Redis URL must be redis:// or rediss:// without credentials')
		.default('redis://127.0.0.1:6379')
		.meta({
			title: '地址',
			description: 'redis:// 或 rediss://，不能包含用户名和密码',
			'x-ui': { placeholder: 'redis://127.0.0.1:6379', widget: 'url' },
		}),
	database: z.number().int().min(0).default(0).meta({ title: '数据库编号' }),
	connectTimeoutMs: z
		.number()
		.int()
		.min(1)
		.default(10_000)
		.meta({ title: '连接超时（毫秒）', 'x-ui': { step: 1000 } }),
	disableOfflineQueue: z
		.boolean()
		.default(true)
		.meta({ title: '断线时直接报错', description: '开启后，断线期间的命令立即失败而不是排队等待' }),
})

const ForumRedisConfig = z.object({
	connections: z
		.array(RedisConnectionConfig)
		.min(1)
		.max(64)
		.refine(
			(connections) => new Set(connections.map((c) => c.id)).size === connections.length,
			'Redis connection IDs must be unique',
		)
		.default([
			{
				id: 'default',
				url: 'redis://127.0.0.1:6379',
				database: 0,
				connectTimeoutMs: 10_000,
				disableOfflineQueue: true,
			},
		])
		.meta({
			title: '连接',
			description: '论坛使用的 Redis 连接。修改后需重启本插件',
			'x-ui': { itemLabel: '连接', addLabel: '添加连接', defaultItem: { id: 'default' } },
		}),
})

const MEBIBYTE = 1024 * 1024

const LocalBackendConfig = z.object({
	type: z.literal('local'),
	rootDir: z
		.string()
		.min(1)
		.default('.pluxel/s3')
		.meta({ title: '目录', description: '相对宿主工作目录，保存文件的位置' }),
	bucketName: z.string().min(1).max(255).optional().meta({ title: '子目录名' }),
	syncWrites: z.boolean().default(true).meta({ title: '同步写入' }),
})

const RemoteCredentialsConfig = z
	.discriminatedUnion('type', [
		z.object({ type: z.literal('anonymous') }).meta({ title: '匿名' }),
		z
			.object({
				type: z.literal('vault'),
				key: z.string().min(1).max(256).optional().meta({ title: '密钥记录名' }),
			})
			.meta({ title: '密钥库' }),
	])
	.meta({
		title: '凭据',
		'x-ui': { control: 'segmented', variantLabels: { anonymous: '匿名', vault: '密钥库' } },
	})

const RemoteBackendConfig = z.object({
	type: z.literal('remote'),
	endpoint: z.url().meta({
		title: 'Endpoint',
		description: 'S3 兼容服务地址，不能包含凭据',
		'x-ui': { placeholder: 'https://s3.example.com' },
	}),
	region: z.string().min(1).max(128).default('auto').meta({ title: '区域' }),
	credentials: RemoteCredentialsConfig,
	requestAbortTimeout: z
		.number()
		.int()
		.min(1)
		.default(30_000)
		.meta({ title: '请求超时（毫秒）', 'x-ui': { step: 1000 } }),
	minPartSize: z
		.number()
		.int()
		.min(5 * MEBIBYTE)
		.max(5 * 1024 * MEBIBYTE)
		.default(8 * MEBIBYTE)
		.meta({ title: '分片大小（字节）' }),
})

const BucketConfig = z.object({
	id: z
		.string()
		.regex(/^[a-z][a-z0-9._-]{0,63}$/)
		.meta({ title: '桶 ID', description: '其他插件按这个名字取桶，例如 default' }),
	backend: z.discriminatedUnion('type', [LocalBackendConfig, RemoteBackendConfig]).meta({
		title: '后端',
		'x-ui': {
			control: 'segmented',
			variantLabels: { local: '本地目录', remote: 'S3 兼容服务' },
		},
	}),
})

const ForumStorageConfig = z.object({
	buckets: z
		.array(BucketConfig)
		.min(1)
		.max(64)
		.default([
			{
				id: 'default',
				backend: {
					type: 'local',
					rootDir: '.pluxel/s3',
					bucketName: 'local',
					syncWrites: true,
				},
			},
		])
		.meta({
			title: '存储桶',
			description: '附件和头像所在的存储。修改后需重启本插件',
			'x-ui': { itemLabel: '存储桶', addLabel: '添加存储桶' },
		}),
})

const mountedRoots: Array<{ root: Root; host: HTMLElement }> = []

function mountForm(element: React.ReactElement): HTMLElement {
	const host = document.createElement('div')
	document.body.append(host)
	const root = createRoot(host)
	act(() => {
		root.render(element)
	})
	mountedRoots.push({ root, host })
	return host
}

afterEach(() => {
	while (mountedRoots.length > 0) {
		const entry = mountedRoots.pop()
		if (!entry) continue
		act(() => {
			entry.root.unmount()
		})
		entry.host.remove()
	}
})

describe('P0.5: Zod 4 + Standard JSON Schema + @rjsf/core + HeroUI', () => {
	it('preserves x-ui metadata and validates ForumRedisConfig / ForumStorageConfig', async () => {
		const redisConfigSchema: ConfigSchema = ForumRedisConfig
		const storageConfigSchema: ConfigSchema = ForumStorageConfig

		const redisJson = schemaToJsonSchema(redisConfigSchema, 'draft-07') as RJSFSchema
		const storageJson = schemaToJsonSchema(storageConfigSchema, 'draft-07') as RJSFSchema

		expect(redisJson.properties?.connections).toBeDefined()
		const connectionsProp = redisJson.properties?.connections
		expect(uiMetaOf(connectionsProp)?.addLabel).toBe('添加连接')
		expect(uiMetaOf(connectionsProp)?.itemLabel).toBe('连接')

		const bucketsProp = storageJson.properties?.buckets
		expect(uiMetaOf(bucketsProp)?.addLabel).toBe('添加存储桶')

		const validRedis = await redisConfigSchema['~standard'].validate({
			connections: [{ id: 'cache', url: 'redis://127.0.0.1:6380' }],
		})
		expect(validRedis.issues).toBeUndefined()

		const badRedisUrl = await redisConfigSchema['~standard'].validate({
			connections: [{ id: 'cache', url: 'redis://user:pass@127.0.0.1:6380' }],
		})
		expect(badRedisUrl.issues?.length).toBeGreaterThan(0)

		const dupRedisIds = await redisConfigSchema['~standard'].validate({
			connections: [{ id: 'dup' }, { id: 'dup' }],
		})
		expect(dupRedisIds.issues?.length).toBeGreaterThan(0)
	})

	it('renders ForumRedisConfig with @rjsf/core + HeroUI and adds array items', () => {
		const schema = schemaToJsonSchema(ForumRedisConfig, 'draft-07') as RJSFSchema
		let latestData: unknown

		const host = mountForm(
			createElement(Form, {
				schema,
				validator,
				widgets: heroWidgets,
				templates: {
					FieldTemplate: HeroFieldTemplate,
					ArrayFieldTemplate: HeroArrayFieldTemplate,
				},
				formData: {
					connections: [{ id: 'default', url: 'redis://127.0.0.1:6379' }],
				},
				onChange: (event) => {
					latestData = event.formData
				},
			}),
		)

		expect(host.textContent).toContain('连接 #1')
		expect(host.textContent).toContain('添加连接')
		expect(host.querySelectorAll('[data-array-item]').length).toBe(1)

		const addButton = host.querySelector<HTMLButtonElement>('[data-add-for] button')
		expect(addButton).not.toBeNull()
		act(() => {
			addButton?.click()
		})
		expect(host.querySelectorAll('[data-array-item]').length).toBe(2)
		expect(
			typeof latestData === 'object' &&
				latestData !== null &&
				Array.isArray(Reflect.get(latestData, 'connections'))
				? Reflect.get(latestData, 'connections')
				: [],
		).toHaveLength(2)
	})

	it('renders ForumStorageConfig discriminatedUnion and switches union branch cleanly', () => {
		const schema = schemaToJsonSchema(ForumStorageConfig, 'draft-07') as RJSFSchema
		let latestData: unknown

		const host = mountForm(
			createElement(Form, {
				schema,
				validator,
				widgets: heroWidgets,
				templates: {
					FieldTemplate: HeroFieldTemplate,
					ArrayFieldTemplate: HeroArrayFieldTemplate,
				},
				formData: {
					buckets: [
						{
							id: 'default',
							backend: { type: 'local', rootDir: '.pluxel/s3', syncWrites: true },
						},
					],
				},
				onChange: (event) => {
					latestData = event.formData
				},
			}),
		)

		expect(host.textContent).toContain('存储桶 #1')
		expect(host.textContent).toContain('目录')

		const unionSelect = host.querySelector<HTMLSelectElement>(
			'select#root_buckets_0_backend__oneof_select',
		)
		expect(unionSelect).not.toBeNull()

		act(() => {
			if (unionSelect) {
				unionSelect.value = '1'
				unionSelect.dispatchEvent(new Event('change', { bubbles: true }))
			}
		})

		expect(host.textContent).toContain('Endpoint')
		expect(host.textContent).toContain('凭据')
		expect(latestData).toMatchObject({
			buckets: [{ backend: { type: 'remote' } }],
		})
	})
})

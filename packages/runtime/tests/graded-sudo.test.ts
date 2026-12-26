// Which admin changes ask for sudo, and which switches a module can refuse.
import { definePlugin } from '@pluxum/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createPluxumHttpApp } from '../src/http/index.ts'
import { PluxumRuntime } from '../src/lifecycle/container.ts'

declare module '@pluxum/sdk' {
	interface Services {
		'gs.store': object
	}
}

const Config = z.object({
	banner: z.string().default('hi'),
	server: z
		.string()
		.default('smtp.test')
		.meta({ 'x-ui': { secretTarget: 'password' } }),
	admins: z
		.array(z.string())
		.default([])
		.meta({ 'x-ui': { sudo: true } }),
	hooks: z.array(z.object({ url: z.string().meta({ 'x-ui': { sudo: true } }) })).default([]),
})

let refuse = false

class Plain extends definePlugin({ id: 'plain', config: Config }) {
	setup() {}
}
class Locked extends definePlugin({ id: 'locked', config: Config, sudo: { config: true } }) {
	setup() {}
}
class Bare extends definePlugin({ id: 'bare' }) {
	setup() {}
}
class Installed extends definePlugin({ id: 'installed', config: Config }) {
	setup() {}
}
class Store extends definePlugin({ id: 'store', provides: 'gs.store' }) {
	setup() {
		return {}
	}
}
class Guarded extends definePlugin({
	id: 'guarded',
	inject: ['gs.store'],
	sudo: { disable: true },
}) {
	setup() {
		this.ctx.onBeforeDisable(() =>
			refuse ? { code: 'sign_in_lockout', message: 'nobody could sign in' } : null,
		)
	}
}

async function setup() {
	refuse = false
	const runtime = new PluxumRuntime({ safeMode: false })
	for (const plugin of [Plain, Locked, Bare, Store, Guarded]) runtime.registerBuiltIn(plugin)
	runtime.registerBuiltIn(Installed, { source: 'external' })
	await runtime.startAll()
	const { app } = createPluxumHttpApp({
		runtime,
		allowsOrigin: () => true,
		authorizeAdminActor: (request) => request.headers.get('x-admin-actor'),
		getAdminSessionId: (request) => request.headers.get('x-admin-session'),
	})
	const call = async (method: string, path: string, body?: unknown) => {
		const response = await app.request(`/api/forum/admin${path}`, {
			method,
			headers: {
				'x-admin-actor': 'admin',
				'x-admin-session': 'session',
				'content-type': 'application/json',
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		})
		const json: unknown = await response.json()
		return { status: response.status, json }
	}
	const save = (id: string, value: unknown, secrets?: Record<string, string>) =>
		call('PUT', `/plugins/${id}/config`, { value, ...(secrets ? { secrets } : {}) })
	const verify = () => runtime.getSudo().grant('session', 'password')
	return { runtime, app, call, save, verify }
}

const needsSudo = { status: 403, json: { error: { code: 'SUDO_REQUIRED' } } }

describe('graded sudo', () => {
	it('saves an ordinary setting of a built-in module without it', async () => {
		const { runtime, save } = await setup()
		try {
			expect((await save('plain', { banner: 'new' })).status).toBe(200)
		} finally {
			await runtime.close()
		}
	})

	it('asks for it when a sudo field, a secret server or a list holding one changes', async () => {
		const { runtime, save, verify } = await setup()
		try {
			expect(await save('plain', { admins: ['eve'] })).toMatchObject(needsSudo)
			expect(await save('plain', { server: 'evil.test' })).toMatchObject(needsSudo)
			expect(await save('plain', { hooks: [{ url: 'https://x.test' }] })).toMatchObject(needsSudo)
			expect((await runtime.getConfigSnapshot('plain')).revision).toBe(0)
			// Sending the value it already has is not a change.
			expect((await save('plain', { admins: [], server: 'smtp.test' })).status).toBe(200)
			verify()
			expect((await save('plain', { admins: ['eve'] })).status).toBe(200)
		} finally {
			await runtime.close()
		}
	})

	it('asks for it on every change of a module that says so, lacks a schema or was installed', async () => {
		const { runtime, save } = await setup()
		try {
			expect(await save('locked', { banner: 'new' })).toMatchObject(needsSudo)
			expect(await save('bare', { anything: true })).toMatchObject(needsSudo)
			expect(await save('installed', { banner: 'new' })).toMatchObject(needsSudo)
			expect(await save('plain', { banner: 'new' }, { password: 'p' })).toMatchObject(needsSudo)
		} finally {
			await runtime.close()
		}
	})

	it('asks before switching off a module that says so, or that would take one along', async () => {
		const { runtime, call, verify } = await setup()
		try {
			expect((await call('POST', '/plugins/plain/disable')).status).toBe(200)
			expect((await call('POST', '/plugins/plain/enable')).status).toBe(200)
			expect(await call('POST', '/plugins/guarded/disable')).toMatchObject(needsSudo)
			expect(await call('POST', '/plugins/store/disable')).toMatchObject(needsSudo)
			verify()
			expect((await call('POST', '/plugins/store/disable')).status).toBe(200)
		} finally {
			await runtime.close()
		}
	})

	it('lets a module refuse to be switched off, also along with what it needs', async () => {
		const { runtime, call, verify } = await setup()
		try {
			verify()
			refuse = true
			const refused = {
				status: 409,
				json: { error: { code: 'sign_in_lockout', message: 'nobody could sign in' } },
			}
			expect(await call('POST', '/plugins/guarded/disable')).toEqual(refused)
			expect(await call('POST', '/plugins/store/disable')).toEqual(refused)
			expect(runtime.getState('guarded')?.status).toBe('running')
			expect(runtime.getState('store')?.status).toBe('running')
			refuse = false
			expect((await call('POST', '/plugins/guarded/disable')).status).toBe(200)
		} finally {
			await runtime.close()
		}
	})
})

describe('the module layout', () => {
	const layout = { groups: [{ id: 'social', name: ' Social ', modules: ['plain', 'bare'] }] }

	it('is stored for all admins, one revision after another', async () => {
		const { runtime, app, call } = await setup()
		try {
			expect(await call('GET', '/module-layout')).toEqual({
				status: 200,
				json: { layout: null, revision: 0 },
			})
			const saved = { groups: [{ id: 'social', name: 'Social', modules: ['plain', 'bare'] }] }
			expect(await call('PUT', '/module-layout', { layout, expectedRevision: 0 })).toEqual({
				status: 200,
				json: { layout: saved, revision: 1 },
			})
			expect(await call('GET', '/module-layout')).toEqual({
				status: 200,
				json: { layout: saved, revision: 1 },
			})
			expect(await call('PUT', '/module-layout', { layout, expectedRevision: 0 })).toMatchObject({
				status: 409,
				json: { error: { code: 'layout_conflict' } },
			})
			const anonymous = await app.request('/api/forum/admin/module-layout')
			expect(anonymous.status).toBe(403)
		} finally {
			await runtime.close()
		}
	})

	it('refuses what is not a layout', async () => {
		const { runtime, call } = await setup()
		try {
			const twice = {
				groups: [
					{ id: 'a', name: 'A', modules: ['plain'] },
					{ id: 'b', name: 'B', modules: ['plain'] },
				],
			}
			for (const body of [
				{ expectedRevision: 0 },
				{ layout },
				{ layout: twice, expectedRevision: 0 },
				{ layout: { groups: [{ id: 'a', name: '  ', modules: [] }] }, expectedRevision: 0 },
			]) {
				// oxlint-disable-next-line no-await-in-loop -- one request at a time
				expect((await call('PUT', '/module-layout', body)).status).toBe(400)
			}
		} finally {
			await runtime.close()
		}
	})
})

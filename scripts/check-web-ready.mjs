const bind = process.env.FORUM_WEB_BIND_HOST || '127.0.0.1'
const host = bind === '0.0.0.0' ? '127.0.0.1' : bind
const port = process.env.FORUM_WEB_BIND_PORT || '3100'
try {
	const response = await fetch(`http://${host}:${port}/api/forum/meta`, {
		signal: AbortSignal.timeout(3000),
	})
	if (!response.ok) process.exitCode = 1
} catch {
	process.exitCode = 1
}

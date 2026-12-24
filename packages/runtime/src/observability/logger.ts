import pino from 'pino'

/** `Failed query: <first line>`, without the parameter values Drizzle appends to the message. */
function withoutParams(query: string): string {
	return `Failed query: ${query.trim().split('\n', 1)[0] ?? ''}`
}

/**
 * pino's error serializer minus SQL parameter values: they hold e-mail addresses, password and token
 * hashes, and post bodies.
 */
export function serializeError(error: unknown): unknown {
	if (!(error instanceof Error)) return error
	const serialized = pino.stdSerializers.err(error)
	let current: unknown = error
	for (let depth = 0; current instanceof Error && depth < 8; depth += 1) {
		const query: unknown = Reflect.get(current, 'query')
		if (typeof query === 'string' && Reflect.has(current, 'params') && current.message) {
			const safe = withoutParams(query)
			serialized.message = serialized.message.replaceAll(current.message, safe)
			serialized.stack = serialized.stack.replaceAll(current.message, safe)
		}
		current = current.cause
	}
	delete serialized.query
	delete serialized.params
	if (error instanceof AggregateError) {
		serialized.aggregateErrors = error.errors.map((item) => serializeError(item))
	}
	return serialized
}

export function createRuntimeLogger(destination?: pino.DestinationStream): pino.Logger {
	return pino(
		{
			level: 'info',
			serializers: { error: serializeError, err: serializeError },
			hooks: {
				// Given an error and no message, pino would use `error.message` as it is.
				logMethod(args, method) {
					const [first] = args
					if (args.length === 1 && first instanceof Error) {
						const query: unknown = Reflect.get(first, 'query')
						if (typeof query === 'string') {
							return method.apply(this, [first, withoutParams(query)])
						}
					}
					return method.apply(this, args)
				},
			},
		},
		destination,
	)
}

/** Passes on at most one call a minute, for failures that repeat on every request. */
export function oncePerMinute<A extends readonly unknown[]>(
	log: (...args: A) => void,
): (...args: A) => void {
	let next = 0
	return (...args) => {
		const now = Date.now()
		if (now < next) return
		next = now + 60_000
		log(...args)
	}
}

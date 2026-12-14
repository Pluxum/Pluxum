export function runSequential<T>(
	items: readonly T[],
	fn: (item: T) => void | Promise<void>,
): Promise<void> {
	return items.reduce<Promise<void>>((chain, item) => chain.then(() => fn(item)), Promise.resolve())
}

export function isEnoent(error: unknown): boolean {
	return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT'
}

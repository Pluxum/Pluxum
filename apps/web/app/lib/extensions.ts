import type { MetaDto } from '@pluxum/domain'

/**
 * Whether the extension with this ID (`UiSlotDto.extId`) is running, by `/meta`'s `extensions`:
 * it holds for an extension that fills no slot as well (one that only serves pages).
 */
export function isExtensionRunning(
	meta: Pick<MetaDto, 'extensions'> | null | undefined,
	extId: string,
): boolean {
	return meta?.extensions.includes(extId) === true
}

/** The running extensions' IDs as a set, for several lookups at once. */
export function runningExtensionSet(meta: Pick<MetaDto, 'extensions'> | null | undefined) {
	return new Set(meta?.extensions ?? [])
}

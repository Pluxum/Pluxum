import {
	CompactEncrypt,
	compactDecrypt,
	decodeProtectedHeader,
	exportJWK,
	generateKeyPair,
	importJWK,
	type JWK,
} from 'jose'

export const SECRET_JWE_ALG = 'ECDH-ES+A256KW' as const
export const SECRET_JWE_ENC = 'A256GCM' as const

export interface SecretKeyPair {
	readonly kid: string
	readonly publicJwk: JWK
	readonly privateJwk: JWK
}

export interface SecretKeyring {
	readonly currentKid: string
	readonly keys: Readonly<Record<string, SecretKeyPair>>
}

export interface SecretScope {
	readonly pluginId: string
	readonly secretKey: string
}

export async function generateSecretKeyPair(kid: string): Promise<SecretKeyPair> {
	if (!kid) throw new TypeError('Key ID (kid) must be non-empty')
	const { publicKey, privateKey } = await generateKeyPair(SECRET_JWE_ALG, {
		crv: 'X25519',
		extractable: true,
	})
	const publicJwk = await exportJWK(publicKey)
	const privateJwk = await exportJWK(privateKey)
	publicJwk.kid = kid
	privateJwk.kid = kid
	return { kid, publicJwk, privateJwk }
}

export function createKeyring(pairs: readonly SecretKeyPair[], currentKid?: string): SecretKeyring {
	if (pairs.length === 0) {
		throw new TypeError('SecretKeyring requires at least one key pair')
	}
	const keys: Record<string, SecretKeyPair> = {}
	for (const pair of pairs) {
		keys[pair.kid] = pair
	}
	const activeKid = currentKid ?? pairs[pairs.length - 1]?.kid
	if (!activeKid || !(activeKid in keys)) {
		throw new Error(`Active kid "${activeKid}" does not exist in keyring`)
	}
	return { currentKid: activeKid, keys }
}

export function addKeyToKeyring(
	keyring: SecretKeyring,
	pair: SecretKeyPair,
	makeCurrent = true,
): SecretKeyring {
	return {
		currentKid: makeCurrent ? pair.kid : keyring.currentKid,
		keys: {
			...keyring.keys,
			[pair.kid]: pair,
		},
	}
}

export function removeKeyFromKeyring(keyring: SecretKeyring, kid: string): SecretKeyring {
	if (kid === keyring.currentKid) {
		throw new Error(`Cannot remove active currentKid "${kid}" from keyring`)
	}
	const nextKeys = { ...keyring.keys }
	delete nextKeys[kid]
	return { currentKid: keyring.currentKid, keys: nextKeys }
}

/**
 * Encrypts a plugin secret into a compact JWE (`ECDH-ES+A256KW` + `A256GCM`)
 * binding `{ kid, pluginId, secretKey }` in the JWE Protected Header (AAD).
 */
export async function encryptSecret(
	publicJwk: JWK,
	kid: string,
	scope: SecretScope,
	plaintext: string,
): Promise<string> {
	const publicKey = await importJWK(publicJwk, SECRET_JWE_ALG)
	const payload = new TextEncoder().encode(plaintext)
	return new CompactEncrypt(payload)
		.setProtectedHeader({
			alg: SECRET_JWE_ALG,
			enc: SECRET_JWE_ENC,
			kid,
			pluginId: scope.pluginId,
			secretKey: scope.secretKey,
		})
		.encrypt(publicKey)
}

/**
 * Decrypts a compact JWE secret using the key matching `kid` in `keyring`
 * and strictly verifies that the AAD-protected `pluginId` and `secretKey` match `expectedScope`.
 */
export async function decryptSecret(
	keyring: SecretKeyring,
	expectedScope: SecretScope,
	jwe: string,
): Promise<string> {
	const header = decodeProtectedHeader(jwe)
	const kid = typeof header.kid === 'string' ? header.kid : undefined
	if (!kid) {
		throw new Error('Secret JWE is missing protected header "kid"')
	}
	const keyPair = keyring.keys[kid]
	if (!keyPair) {
		throw new Error(`Secret JWE references unknown keyring kid "${kid}"`)
	}
	const privateKey = await importJWK(keyPair.privateJwk, SECRET_JWE_ALG)
	const { plaintext, protectedHeader } = await compactDecrypt(jwe, privateKey, {
		keyManagementAlgorithms: [SECRET_JWE_ALG],
		contentEncryptionAlgorithms: [SECRET_JWE_ENC],
	})
	if (protectedHeader.alg !== SECRET_JWE_ALG || protectedHeader.enc !== SECRET_JWE_ENC) {
		throw new Error(
			`Secret JWE uses unexpected algorithms: alg=${String(protectedHeader.alg)} enc=${String(protectedHeader.enc)}`,
		)
	}

	const headerPluginId = Reflect.get(protectedHeader, 'pluginId')
	const headerSecretKey = Reflect.get(protectedHeader, 'secretKey')
	if (headerPluginId !== expectedScope.pluginId || headerSecretKey !== expectedScope.secretKey) {
		throw new Error(
			`Secret JWE scope mismatch: expected ${expectedScope.pluginId}/${expectedScope.secretKey}`,
		)
	}

	return new TextDecoder().decode(plaintext)
}

/** Re-encrypts an existing JWE secret under the keyring's current public key. */
export async function reencryptSecret(
	keyring: SecretKeyring,
	scope: SecretScope,
	jwe: string,
): Promise<string> {
	const plaintext = await decryptSecret(keyring, scope, jwe)
	const current = keyring.keys[keyring.currentKid]
	if (!current) {
		throw new Error(`Current keyring kid "${keyring.currentKid}" not found`)
	}
	return encryptSecret(current.publicJwk, current.kid, scope, plaintext)
}

#!/usr/bin/env node
// Folds the saved Host state of several Plugins into the one Plugin that replaces them.
//
// Merging Plugins (Pluxum Reactions, Solved, … → Pluxum Interactions) leaves their state under
// the old identities. Rows move by themselves: the new Plugin's first migration copies them out of
// the old schemas. This script moves the rest:
//
// - the Host config (`fs/services/host/config/config.json`): each old Plugin's saved config goes
//   under a key of the new Plugin's config (`old=key`), or is merged into its top level (`old`);
// - the Workbench plugin groups (`fs/services/host/management/plugin-groups.json`): the new Plugin
//   takes the place of the first old one, the others are dropped.
//
// Vault is not touched. Stop the host first (it would write the old state back) and back up the
// data root. Old schemas stay in the database until removed by hand.
//
// Usage:
//   node scripts/merge-plugins.mjs --data host/web/.pluxel [--dry-run] \
//     --into @pluxum/posts::ForumPostsPlugin \
//     @pluxum/reactions::ForumReactionsPlugin=reactions @pluxum/solved::ForumSolvedPlugin ...

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const take = (name, withValue) => {
	const index = args.indexOf(name)
	if (index < 0) return withValue ? undefined : false
	const [, value] = args.splice(index, withValue ? 2 : 1)
	return withValue ? value : true
}
const dryRun = take('--dry-run', false)
const dataRoot = resolve(take('--data', true) ?? 'host/web/.pluxel')
const into = take('--into', true)

const parse = (text) => {
	const match = /^(@[^/]+\/[^:]+)::(\w+)$/.exec(text)
	if (!match) throw new Error(`expected @scope/package::Class, got ${text}`)
	return { packageName: match[1], exportName: match[2], ref: `package:${match[1]}::${match[2]}` }
}
if (!into) throw new Error('--into @scope/package::Class is required')
const target = parse(into)
const sources = args.map((arg) => {
	const [address, key] = arg.split('=')
	return { ...parse(address), key: key ?? null }
})
if (sources.length === 0) throw new Error('nothing to merge')

const log = (...parts) => console.log(dryRun ? '[dry run]' : '', ...parts)
const isOwner = (owner, plugin) =>
	owner?.definition?.entry?.packageName === plugin.packageName &&
	owner?.definition?.exportName === plugin.exportName

// --- Host config --------------------------------------------------------------------------------

const configPath = join(dataRoot, 'fs/services/host/config/config.json')
if (existsSync(configPath)) {
	const file = JSON.parse(readFileSync(configPath, 'utf8'))
	const plugins = file.json.plugins
	let entry = plugins.find((item) => isOwner(item.owner, target))
	const merged = { ...entry?.config }
	let moved = 0
	for (const source of sources) {
		const index = plugins.findIndex((item) => isOwner(item.owner, source))
		if (index < 0) continue
		const [old] = plugins.splice(index, 1)
		if (source.key === null) Object.assign(merged, old.config)
		else merged[source.key] = { ...old.config, ...merged[source.key] }
		log(`config: ${source.ref} → ${target.ref}${source.key ? ` (${source.key})` : ''}`)
		moved += 1
	}
	if (moved > 0) {
		if (!entry) {
			entry = {
				owner: {
					definition: {
						entry: { kind: 'package-root', packageName: target.packageName },
						exportName: target.exportName,
					},
					variant: 'default',
				},
			}
			plugins.push(entry)
		}
		entry.config = merged
		log(`config of ${target.ref}:`, JSON.stringify(merged))
		if (!dryRun) writeFileSync(configPath, `${JSON.stringify(file, null, 2)}\n`)
	}
}

// --- Workbench plugin groups --------------------------------------------------------------------

const groupsPath = join(dataRoot, 'fs/services/host/management/plugin-groups.json')
if (existsSync(groupsPath)) {
	const file = JSON.parse(readFileSync(groupsPath, 'utf8'))
	const old = new Set(sources.map((source) => source.ref))
	let placed = file.groups.some((group) => group.plugins.includes(target.ref))
	for (const group of file.groups) {
		group.plugins = group.plugins.flatMap((ref) => {
			if (!old.has(ref)) return [ref]
			if (placed) return []
			placed = true
			log(`group ${group.id}: ${ref} → ${target.ref}`)
			return [target.ref]
		})
	}
	if (!dryRun) writeFileSync(groupsPath, `${JSON.stringify(file, null, 2)}\n`)
}

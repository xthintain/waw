#!/usr/bin/env node
/**
 * Pack the TUI host into a self-contained directory (the checkout/dev bundle).
 *
 * The bundle needs neither the repo nor `tsx` at runtime:
 *
 *   <out>/package.json                 rewritten manifest (compiled entry)
 *   <out>/dist/                        `tsc` output of `tui`
 *   <out>/skills/                      the shipped skill books
 *   <out>/templates/                   spec-kit templates
 *   <out>/node_modules/                production dependencies
 *   <out>/vendor/                      built workspace packages
 *   <out>/host-bundle.json             version stamp
 *
 * Default target: `~/.local/share/waw/host` (the supervisor's first choice).
 * It uses the system Node; the installer bundle built by
 * `build-host-resource.mjs` carries its own.
 *
 * Usage: node scripts/pack-tui-host.mjs [out-dir]
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { packHostBundle } from './host-bundle/pack.mjs'

const outDir = resolve(process.argv[2] ?? join(homedir(), '.local/share/waw/host'))
await packHostBundle({ mode: 'user', outDir })

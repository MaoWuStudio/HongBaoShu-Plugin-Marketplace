// SPDX-License-Identifier: MPL-2.0

// Match an exact package spec in the executable position, not a version-shaped
// argument somewhere in the plugin's own flags.
const npmPackage = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu
const numeric = /^(?:0|[1-9]\d*)$/u
function exactVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+([a-zA-Z0-9.-]+))?$/u.exec(version)
  if (!match || !match.slice(1, 4).every(part => numeric.test(part))) return false
  const validPart = part => /^[a-zA-Z0-9-]+$/u.test(part)
  if (match[4]?.split('.').some(part => !validPart(part) || (/^\d+$/u.test(part) && !numeric.test(part)))) return false
  return !match[5]?.split('.').some(part => !validPart(part))
}

function pinnedLauncher({ command, args }) {
  if (command === 'npx') {
    const spec = args[['-y', '--yes'].includes(args[0]) ? 1 : 0]
    const at = spec?.lastIndexOf('@')
    return at > 0 && npmPackage.test(spec.slice(0, at)) && exactVersion(spec.slice(at + 1))
  }
  if (command === 'uvx') return /^[a-zA-Z0-9][\w.-]*@\d+(?:\.\d+)+$/u.test(args[0])
  // A bare local executable or script path does not identify its content.
  return false
}

export function requireReleasePins(entries) {
  const errors = []
  for (const { id, source } of entries) {
    switch (source.kind) {
      case 'github':
        if (!/^[a-f0-9]{40}$/iu.test(source.ref ?? '')) errors.push(id + ': missing full Git commit SHA')
        break
      case 'zip':
        if (!/^[a-f0-9]{64}$/u.test(source.sha256 ?? '')) errors.push(id + ': missing ZIP SHA-256')
        break
      case 'mcp-stdio':
        if (!pinnedLauncher(source)) errors.push(id + ': unpinned stdio package or unverifiable launcher')
        break
      case 'mcp-http': // The remote implementation is not part of this catalog.
      case 'hosted-plugin': // Converted to a hashed ZIP during compilation.
        break
      default:
        errors.push(id + ': unsupported release source')
    }
  }
  if (errors.length) throw new Error('Cannot publish catalog:\n' + errors.join('\n'))
}

#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from 'fs'
import { resolve, extname, join, relative } from 'path'
import { RULES } from './rules.mjs'

const EXCLUDED_DIRS = new Set([
  'thoughts',
  'node_modules',
  '.next',
  'dist',
])

const EXCLUDED_PATH_PARTS = ['tests/fixtures/']

function printUsage() {
  console.error('Usage: node scanner.mjs --path <file-or-dir> [--blocking] [--format=text|json|github]')
}

function parseArgs(argv) {
  let targetPath = ''
  let blocking = false
  let format = 'text'

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--blocking') {
      blocking = true
      continue
    }

    if (arg === '--path') {
      targetPath = argv[index + 1] ?? ''
      index += 1
      continue
    }

    if (arg.startsWith('--path=')) {
      targetPath = arg.slice('--path='.length)
      continue
    }

    if (arg === '--format') {
      format = argv[index + 1] ?? format
      index += 1
      continue
    }

    if (arg.startsWith('--format=')) {
      format = arg.slice('--format='.length)
      continue
    }
  }

  if (!targetPath) {
    printUsage()
    process.exit(1)
  }

  if (format !== 'text' && format !== 'json' && format !== 'github') {
    console.error(`Unsupported format: ${format}`)
    process.exit(1)
  }

  return {
    targetPath: resolve(targetPath),
    blocking,
    format,
  }
}

function shouldSkipPath(path) {
  return EXCLUDED_PATH_PARTS.some(part => path.includes(part))
}

function isSupportedFile(path) {
  const extension = extname(path)
  return extension === '.ts' || extension === '.tsx'
}

function collectFiles(targetPath) {
  const stats = statSync(targetPath)
  if (stats.isFile()) {
    return isSupportedFile(targetPath) && !shouldSkipPath(targetPath) ? [targetPath] : []
  }

  if (!stats.isDirectory()) {
    return []
  }

  const files = []

  function walk(currentPath) {
    for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
      const fullPath = join(currentPath, entry.name)

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name) || shouldSkipPath(fullPath)) {
          continue
        }

        walk(fullPath)
        continue
      }

      if (!entry.isFile()) {
        continue
      }

      if (!isSupportedFile(fullPath) || shouldSkipPath(fullPath)) {
        continue
      }

      files.push(resolve(fullPath))
    }
  }

  walk(targetPath)
  return files.sort((left, right) => left.localeCompare(right))
}

function cloneRegex(regex) {
  return new RegExp(regex.source, regex.flags)
}

function normalizeSnippet(line) {
  return line.trim().replace(/\s+/g, ' ')
}

function scanLineRule({ file, line, lineNumber, rule, findings }) {
  if (!line) {
    return
  }

  if (rule.guardRegex && cloneRegex(rule.guardRegex).test(line)) {
    return
  }

  const regex = cloneRegex(rule.regex)
  let match = regex.exec(line)

  while (match) {
    findings.push({
      file,
      line: lineNumber,
      ruleId: rule.id,
      severity: rule.severity,
      message: rule.message,
      snippet: normalizeSnippet(line),
    })

    if (!regex.global) {
      break
    }

    match = regex.exec(line)
  }
}

function scanCountRule({ file, content, lines, rule, findings }) {
  const regex = cloneRegex(rule.regex)
  const matches = [...content.matchAll(regex)]

  if (matches.length < rule.countThreshold) {
    return
  }

  const firstMatch = matches[0]
  const uptoMatch = content.slice(0, firstMatch.index)
  const lineNumber = uptoMatch.split('\n').length
  const snippet = normalizeSnippet(lines[lineNumber - 1] ?? '')

  findings.push({
    file,
    line: lineNumber,
    ruleId: rule.id,
    severity: rule.severity,
    message: rule.message,
    snippet,
  })
}

function scanFile(file) {
  const content = readFileSync(file, 'utf8')
  const lines = content.split('\n')
  const findings = []

  for (const rule of RULES) {
    if (rule.countThreshold) {
      scanCountRule({ file, content, lines, rule, findings })
      continue
    }

    for (let index = 0; index < lines.length; index += 1) {
      scanLineRule({
        file,
        line: lines[index],
        lineNumber: index + 1,
        rule,
        findings,
      })
    }
  }

  return findings
}

function formatText(findings) {
  return findings
    .map(finding => `${finding.file}:${finding.line} [${finding.ruleId}:${finding.severity}] ${finding.message} — ${finding.snippet}`)
    .join('\n')
}

function escapeAnnotationValue(value) {
  return value
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
}

function getAnnotationLevel(severity) {
  if (severity === 'error') {
    return 'error'
  }

  if (severity === 'warning') {
    return 'warning'
  }

  return 'notice'
}

function formatGithub(findings) {
  return findings
    .map(finding => {
      const level = getAnnotationLevel(finding.severity)
      const file = relative(process.cwd(), finding.file).split('\\').join('/')
      const message = escapeAnnotationValue(
        `[${finding.ruleId}:${finding.severity}] ${finding.message} — ${finding.snippet}`,
      )

      return `::${level} file=${file},line=${finding.line}::${message}`
    })
    .join('\n')
}

function main() {
  const { targetPath, blocking, format } = parseArgs(process.argv.slice(2))
  const files = collectFiles(targetPath)
  const findings = files.flatMap(scanFile)

  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(findings, null, 2)}\n`)
  } else if (format === 'github' && findings.length > 0) {
    process.stdout.write(`${formatGithub(findings)}\n`)
  } else if (findings.length > 0) {
    process.stdout.write(`${formatText(findings)}\n`)
  }

  process.exit(blocking && findings.length > 0 ? 1 : 0)
}

main()

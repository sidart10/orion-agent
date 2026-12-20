/**
 * Unit tests for file-path-detection utility.
 * Tests the isFilePath() multi-strategy detector used by ClickableCode and ClickableText.
 *
 * Strategies:
 * 1. Paths with extensions (absolute, tilde, relative — requires at least one `/`)
 * 2. Well-known extension-less files (Dockerfile, .gitignore, etc.)
 * 3. Single filenames with known code extensions (inline-code only)
 * 4. Absolute paths without extensions (/usr/local/bin/node)
 */

import { describe, it, expect } from 'vitest'
import { isFilePath, isRelativePath } from '@/lib/chat/file-path-detection'

describe('isFilePath', () => {
  describe('absolute paths (original behavior)', () => {
    it('absolute path with nested directories', () => {
      expect(isFilePath('/Users/example/Orion/notes.md')).toBe(true)
    })

    it('home-relative path with nested directories', () => {
      expect(isFilePath('~/Orion/projects/report/draft.md')).toBe(true)
    })

    it('short absolute path', () => {
      expect(isFilePath('/tmp/data.csv')).toBe(true)
    })

    it('dotfile in path (hidden config file)', () => {
      expect(isFilePath('/home/user/.config/settings.json')).toBe(true)
    })

    it('log file in /var', () => {
      expect(isFilePath('/var/log/app.log')).toBe(true)
    })

    it('tsx extension', () => {
      expect(isFilePath('/path/to/file.tsx')).toBe(true)
    })

    it('home-relative Desktop path', () => {
      expect(isFilePath('~/Desktop/report.pdf')).toBe(true)
    })

    it('Rust source file', () => {
      expect(isFilePath('/Users/example/code/main.rs')).toBe(true)
    })

    it('dotfile with extension (.env)', () => {
      expect(isFilePath('/path/to/.env')).toBe(true)
    })
  })

  describe('relative paths (NEW)', () => {
    it('relative path with directory', () => {
      expect(isFilePath('src/hooks/useParaSync.ts')).toBe(true)
    })

    it('relative path with ./', () => {
      expect(isFilePath('./relative/path.ts')).toBe(true)
    })

    it('parent-relative path with ../', () => {
      expect(isFilePath('../parent/file.ts')).toBe(true)
    })

    it('deep relative path', () => {
      expect(isFilePath('src/components/chat/ClickableCode.tsx')).toBe(true)
    })

    it('lib path', () => {
      expect(isFilePath('lib/bar/baz.rs')).toBe(true)
    })

    it('test file path', () => {
      expect(isFilePath('components/Button.test.tsx')).toBe(true)
    })

    it('double dot traversal', () => {
      expect(isFilePath('../../utils/helper.ts')).toBe(true)
    })
  })

  describe('well-known extension-less files (NEW)', () => {
    it('Dockerfile', () => {
      expect(isFilePath('Dockerfile')).toBe(true)
    })

    it('Makefile', () => {
      expect(isFilePath('Makefile')).toBe(true)
    })

    it('.gitignore', () => {
      expect(isFilePath('.gitignore')).toBe(true)
    })

    it('.env', () => {
      expect(isFilePath('.env')).toBe(true)
    })

    it('LICENSE', () => {
      expect(isFilePath('LICENSE')).toBe(true)
    })

    it('CLAUDE.md', () => {
      expect(isFilePath('CLAUDE.md')).toBe(true)
    })

    it('_meta.yaml', () => {
      expect(isFilePath('_meta.yaml')).toBe(true)
    })

    it('well-known file with path prefix', () => {
      expect(isFilePath('src/Dockerfile')).toBe(true)
    })

    it('.env.local', () => {
      expect(isFilePath('.env.local')).toBe(true)
    })

    it('.editorconfig', () => {
      expect(isFilePath('.editorconfig')).toBe(true)
    })
  })

  describe('single filenames with known extensions (inline-code only)', () => {
    it('package.json', () => {
      expect(isFilePath('package.json')).toBe(true)
    })

    it('tsconfig.json', () => {
      expect(isFilePath('tsconfig.json')).toBe(true)
    })

    it('vitest.config.ts', () => {
      expect(isFilePath('vitest.config.ts')).toBe(true)
    })

    it('main.rs', () => {
      expect(isFilePath('main.rs')).toBe(true)
    })

    it('index.html', () => {
      expect(isFilePath('index.html')).toBe(true)
    })

    it('style.css', () => {
      expect(isFilePath('style.css')).toBe(true)
    })

    it('NOT detected in plain-text context (too ambiguous)', () => {
      expect(isFilePath('package.json', 'plain-text')).toBe(false)
    })
  })

  describe('absolute paths without extensions (Strategy 5)', () => {
    it('/usr/local/bin/node', () => {
      expect(isFilePath('/usr/local/bin/node')).toBe(true)
    })

    it('~/bin/script', () => {
      expect(isFilePath('~/bin/script')).toBe(true)
    })

    it('just /a is too short', () => {
      expect(isFilePath('/a')).toBe(false)
    })
  })

  describe('inline-code context — paths with spaces', () => {
    it('allows spaces in inline-code context', () => {
      expect(isFilePath('/path/to/file with spaces.md', 'inline-code')).toBe(true)
    })

    it('rejects spaces in plain-text context', () => {
      expect(isFilePath('/path/to/file with spaces.md', 'plain-text')).toBe(false)
    })
  })

  describe('plain-text context — stricter filtering', () => {
    it('accepts well-known relative path', () => {
      expect(isFilePath('src/hooks/useParaSync.ts', 'plain-text')).toBe(true)
    })

    it('rejects single filename (no path segments)', () => {
      expect(isFilePath('package.json', 'plain-text')).toBe(false)
    })

    it('rejects unknown extension', () => {
      expect(isFilePath('input/output.format', 'plain-text')).toBe(false)
    })

    it('accepts known extension with path', () => {
      expect(isFilePath('lib/utils/helper.ts', 'plain-text')).toBe(true)
    })
  })

  describe('paths that should NOT match', () => {
    it('shell command (npm install)', () => {
      expect(isFilePath('npm install')).toBe(false)
    })

    it('bare variable name', () => {
      expect(isFilePath('someVariable')).toBe(false)
    })

    it('function call', () => {
      expect(isFilePath('console.log()')).toBe(false)
    })

    it('URL', () => {
      expect(isFilePath('https://example.com/page')).toBe(false)
    })

    it('git command with arguments', () => {
      expect(isFilePath('git commit -m "msg"')).toBe(false)
    })

    it('error message', () => {
      expect(isFilePath('ERROR: something')).toBe(false)
    })

    it('boolean literal', () => {
      expect(isFilePath('true')).toBe(false)
    })

    it('shell command with flags', () => {
      expect(isFilePath('ls -la')).toBe(false)
    })

    it('bare directory name (no slash prefix)', () => {
      expect(isFilePath('node_modules')).toBe(false)
    })

    it('directory path ending with slash (no extension)', () => {
      expect(isFilePath('/just-a-directory/')).toBe(false)
    })

    it('empty string', () => {
      expect(isFilePath('')).toBe(false)
    })

    it('version number', () => {
      expect(isFilePath('v1.2.3')).toBe(false)
    })

    it('property access', () => {
      expect(isFilePath('error.message')).toBe(false)
    })

    it('method call with object', () => {
      expect(isFilePath('Array.from()')).toBe(false)
    })

    it('bare extension word', () => {
      expect(isFilePath('json')).toBe(false)
    })

    it('bare extension with dot', () => {
      expect(isFilePath('.ts')).toBe(false)
    })
  })

  describe('edge cases', () => {
    it('very short valid path', () => {
      expect(isFilePath('/a.b')).toBe(true)
    })

    it('extension at max length (10 chars)', () => {
      expect(isFilePath('/file.abcdefghij')).toBe(true)
    })

    it('extension exceeding max length (11 chars)', () => {
      expect(isFilePath('/file.abcdefghijk')).toBe(false)
    })

    it('trims whitespace before testing', () => {
      expect(isFilePath('  /tmp/data.csv  ')).toBe(true)
    })

    it('string shorter than 3 chars returns false', () => {
      expect(isFilePath('/a')).toBe(false)
    })

    it('root-level file', () => {
      expect(isFilePath('/Makefile.mk')).toBe(true)
    })

    it('node_modules path (unusual but valid)', () => {
      expect(isFilePath('node_modules/foo/bar.js')).toBe(true)
    })
  })
})

describe('isRelativePath', () => {
  it('returns true for relative path', () => {
    expect(isRelativePath('src/foo.ts')).toBe(true)
  })

  it('returns true for ./ prefixed', () => {
    expect(isRelativePath('./foo.ts')).toBe(true)
  })

  it('returns true for ../ prefixed', () => {
    expect(isRelativePath('../foo.ts')).toBe(true)
  })

  it('returns true for bare filename', () => {
    expect(isRelativePath('package.json')).toBe(true)
  })

  it('returns false for absolute path', () => {
    expect(isRelativePath('/abs/foo.ts')).toBe(false)
  })

  it('returns false for tilde path', () => {
    expect(isRelativePath('~/foo.ts')).toBe(false)
  })

  it('trims whitespace', () => {
    expect(isRelativePath('  src/foo.ts  ')).toBe(true)
  })
})

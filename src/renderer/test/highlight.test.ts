import { describe, it, expect } from 'vitest'
import { resolveLanguage, highlightLines } from '../lib/highlight'

describe('resolveLanguage', () => {
  it('is case-insensitive', () => {
    expect(resolveLanguage('Main.GO')).toBe('go')
    expect(resolveLanguage('App.TSX')).toBe('typescript')
  })

  it('resolves .env (dotfile) as bash', () => {
    expect(resolveLanguage('.env')).toBe('bash')
    expect(resolveLanguage('app/.env')).toBe('bash')
  })

  it('maps extensionless well-known files by bare name', () => {
    expect(resolveLanguage('Makefile')).toBe('makefile')
    expect(resolveLanguage('services/api/Dockerfile')).toBe('dockerfile')
    expect(resolveLanguage('Gemfile')).toBe('ruby')
  })

  it('returns null for .txt and noisy-if-highlighted files', () => {
    expect(resolveLanguage('notes.txt')).toBeNull()
    expect(resolveLanguage('.gitignore')).toBeNull()
    expect(resolveLanguage('pnpm-lock.lock')).toBeNull()
  })

  it('returns null for unmapped extensions', () => {
    expect(resolveLanguage('archive.bin')).toBeNull()
  })
})

describe('highlightLines', () => {
  it('returns one entry per source line', () => {
    expect(highlightLines('a\nb\nc', null)).toEqual(['a', 'b', 'c'])
  })

  it('HTML-escapes plain-text lines', () => {
    const out = highlightLines('<script>alert(1)</script>', null)
    expect(out).toHaveLength(1)
    expect(out[0]).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out[0]).not.toContain('<script>')
  })

  it('falls back to plain text for unknown languages', () => {
    const out = highlightLines('foo & bar', 'not-a-language')
    expect(out).toEqual(['foo &amp; bar'])
  })

  it('returns an empty string for empty input', () => {
    expect(highlightLines('', null)).toEqual([''])
    expect(highlightLines('', 'typescript')).toEqual([''])
  })

  it('produces hljs-* tokens for typescript', () => {
    const out = highlightLines('const x = 1', 'typescript')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/hljs-keyword/)
    expect(out[0]).toContain('const')
  })

  it('keeps multi-line tokens consistent across lines', () => {
    const src = '/* line one\n   line two */\nconst x = 1'
    const out = highlightLines(src, 'typescript')
    expect(out).toHaveLength(3)
    expect(out[0]).toMatch(/hljs-comment/)
    expect(out[1]).toMatch(/hljs-comment/)
    expect(out[0].endsWith('</span>')).toBe(true)
    expect(out[1].startsWith('<span')).toBe(true)
  })

  it('each highlighted line has balanced span tags', () => {
    const src = `function f() {\n  return "hello\\nworld"\n}`
    const out = highlightLines(src, 'typescript')
    for (const line of out) {
      const opens = (line.match(/<span\b/g) ?? []).length
      const closes = (line.match(/<\/span>/g) ?? []).length
      expect(opens).toBe(closes)
    }
  })

  it('preserves trailing blank line', () => {
    const out = highlightLines('a\n', 'typescript')
    expect(out).toHaveLength(2)
    expect(out[1]).toBe('')
  })
})

it.each([
  ['a.js', 'const x', 'keyword', 'const'],
  ['a.tsx', 'const x', 'keyword', 'const'],
  ['a.json', '{"a": 1}', 'number', '1'],
  ['a.sh', 'echo hi # note', 'comment', '# note'],
  ['build.bat', 'rem note', 'comment', 'rem note'],
  ['a.css', 'a { color: red }', 'attribute', 'color'],
  ['a.scss', '$gap: 4px;', 'variable', '$gap'],
  ['a.less', '@gap: 4px;', 'variable', '@gap:'],
  ['a.go', 'func f() {}', 'keyword', 'func'],
  ['README.md', '- item', 'bullet', '-'],
  ['logo.svg', '<!-- note -->', 'comment', '&lt;!-- note --&gt;'],
  ['ci.yml', 'name: ci', 'attr', 'name:'],
  ['Cargo.toml', '[package]', 'section', '[package]'],
  ['Dockerfile', 'FROM node', 'keyword', 'FROM'],
  ['Makefile', '# note', 'comment', '# note'],
  ['a.py', 'def f(): pass', 'keyword', 'def'],
  ['a.rs', 'fn f() {}', 'keyword', 'fn'],
  ['a.c', 'return 0;', 'keyword', 'return'],
  ['a.hpp', 'return 0;', 'keyword', 'return'],
  ['a.cs', 'return x;', 'keyword', 'return'],
  ['A.java', 'return x;', 'keyword', 'return'],
  ['A.kt', 'return x', 'keyword', 'return'],
  ['A.swift', 'return x', 'keyword', 'return'],
  ['Gemfile', 'def f; end', 'keyword', 'def'],
  ['a.php', '<?php return 1;', 'keyword', 'return'],
  ['a.sql', 'select 1', 'keyword', 'select'],
])('colours the code in %s', (...[file, code, token, text]) => {
  expect(highlightLines(code, resolveLanguage(file)).join('\n')).toContain(`<span class="hljs-${token}">${text}</span>`)
})

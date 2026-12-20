/**
 * file-classifier unit tests — every extension → expected FileKind, plus the
 * CLAUDE.md / case-insensitivity / no-extension edge cases.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 §5 (TASK-001).
 */

import { describe, it, expect } from 'vitest'
import {
  classifyFile,
  FILE_KIND_ORDER,
  FILE_KIND_LABELS,
  type FileKind,
} from '@/lib/canvas/file-classifier'

describe('classifyFile', () => {
  const cases: Array<[string, FileKind]> = [
    // artifact
    ['task-dashboard.html', 'artifact'],
    ['page.htm', 'artifact'],
    // image (all IMAGE_EXTENSIONS)
    ['hero-orion.png', 'image'],
    ['photo.jpg', 'image'],
    ['photo.jpeg', 'image'],
    ['loop.gif', 'image'],
    ['art.webp', 'image'],
    ['old.bmp', 'image'],
    ['fav.ico', 'image'],
    ['logo.svg', 'image'],
    // video (all VIDEO_EXTENSIONS)
    ['launch-teaser.mp4', 'video'],
    ['clip.mov', 'video'],
    ['demo.webm', 'video'],
    ['legacy.avi', 'video'],
    ['raw.mkv', 'video'],
    // audio (all AUDIO_EXTENSIONS)
    ['vo.mp3', 'audio'],
    ['take.wav', 'audio'],
    ['stream.aac', 'audio'],
    ['master.flac', 'audio'],
    ['sound.ogg', 'audio'],
    ['voice.m4a', 'audio'],
    // doc
    ['launch-week-playbook.md', 'doc'],
    ['notes.txt', 'doc'],
    ['letter.rtf', 'doc'],
    ['brief.pdf', 'doc'],
    // data
    ['launch-metrics.csv', 'data'],
    ['table.tsv', 'data'],
    ['config.json', 'data'],
    ['sheet.xlsx', 'data'],
    ['legacy.xls', 'data'],
    // other (code + unknown + no ext)
    ['script.ts', 'other'],
    ['app.js', 'other'],
    ['main.py', 'other'],
    ['lib.rs', 'other'],
    ['mystery.zzz', 'other'],
    ['Makefile', 'other'],
    ['LICENSE', 'other'],
  ]

  it.each(cases)('classifies %s → %s', (name, kind) => {
    expect(classifyFile(name)).toBe(kind)
  })

  it('classifies CLAUDE.md as doc (hook excludes it from Docs, not the classifier)', () => {
    expect(classifyFile('CLAUDE.md')).toBe('doc')
  })

  it('is case-insensitive on the extension', () => {
    expect(classifyFile('HERO.PNG')).toBe('image')
    expect(classifyFile('INDEX.HTML')).toBe('artifact')
    expect(classifyFile('DATA.CSV')).toBe('data')
  })

  it('uses the last dot-segment for multi-dot names', () => {
    expect(classifyFile('hero.final.png')).toBe('image')
    expect(classifyFile('archive.tar.gz')).toBe('other')
  })

  it('treats a dotfile with no real extension as other', () => {
    // '.gitignore'.split('.') → ['', 'gitignore'] → ext 'gitignore' → other
    expect(classifyFile('.gitignore')).toBe('other')
  })
})

describe('FILE_KIND_ORDER / FILE_KIND_LABELS', () => {
  it('orders Docs first and Other last', () => {
    expect(FILE_KIND_ORDER[0]).toBe('doc')
    expect(FILE_KIND_ORDER[FILE_KIND_ORDER.length - 1]).toBe('other')
  })

  it('covers all 7 kinds with labels', () => {
    expect(FILE_KIND_ORDER).toHaveLength(7)
    for (const kind of FILE_KIND_ORDER) {
      expect(FILE_KIND_LABELS[kind]).toBeTruthy()
    }
  })
})

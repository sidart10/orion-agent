import { describe, it, expect } from 'vitest'
import { extractOrionActionFromBash } from '@/lib/canvas/extract-media-paths'

describe('extractOrionActionFromBash', () => {
  it('parses a successful media result from plain text', () => {
    const text = '{"orion_action":"media","success":true,"type":"image","paths":["/tmp/img.png"],"metadata":{}}'
    const result = extractOrionActionFromBash(text)
    expect(result).toEqual({
      action: 'media',
      type: 'image',
      paths: ['/tmp/img.png'],
      metadata: {},
    })
  })

  it('handles multiline Bash output, picking the JSON from the last lines', () => {
    const text = [
      'Resolving dependencies...',
      'Installed google-genai 1.2.0',
      '  warning: something harmless',
      '{"orion_action":"media","success":true,"type":"video","paths":["/out/v.mp4"],"metadata":{"duration":12}}',
    ].join('\n')
    const result = extractOrionActionFromBash(text)
    expect(result).toEqual({
      action: 'media',
      type: 'video',
      paths: ['/out/v.mp4'],
      metadata: { duration: 12 },
    })
  })

  it('returns null when orion_action is not media', () => {
    const text = '{"orion_action":"cron","success":true}'
    expect(extractOrionActionFromBash(text)).toBeNull()
  })

  it('returns null when success is false', () => {
    const text = '{"orion_action":"media","success":false,"error":"API failure"}'
    expect(extractOrionActionFromBash(text)).toBeNull()
  })

  it('returns null for empty string', () => {
    expect(extractOrionActionFromBash('')).toBeNull()
  })

  it('returns null for null/undefined input', () => {
    expect(extractOrionActionFromBash(null)).toBeNull()
    expect(extractOrionActionFromBash(undefined)).toBeNull()
  })

  it('handles MCP content array format', () => {
    const input = [
      {
        type: 'text',
        text: 'uv install logs...\n{"orion_action":"media","success":true,"type":"image","paths":["/a.png"],"metadata":{}}',
      },
    ]
    const result = extractOrionActionFromBash(input)
    expect(result).toEqual({
      action: 'media',
      type: 'image',
      paths: ['/a.png'],
      metadata: {},
    })
  })

  it('handles content array with no matching text block', () => {
    const input = [{ type: 'image', data: 'base64...' }]
    expect(extractOrionActionFromBash(input)).toBeNull()
  })

  it('falls back to extractMediaPaths when paths field is missing', () => {
    const text = '{"orion_action":"media","success":true,"type":"image","image_path":"/fallback.png"}'
    const result = extractOrionActionFromBash(text)
    expect(result).not.toBeNull()
    expect(result!.paths).toEqual(['/fallback.png'])
  })

  it('returns type "unknown" when type field is missing', () => {
    const text = '{"orion_action":"media","success":true,"paths":["/x.png"]}'
    const result = extractOrionActionFromBash(text)
    expect(result).not.toBeNull()
    expect(result!.type).toBe('unknown')
  })

  it('skips non-JSON lines without throwing', () => {
    const text = [
      'Not JSON at all',
      '{broken json',
      '{"orion_action":"media","success":true,"type":"image","paths":["/ok.png"],"metadata":{}}',
    ].join('\n')
    const result = extractOrionActionFromBash(text)
    expect(result).not.toBeNull()
    expect(result!.paths).toEqual(['/ok.png'])
  })

  it('returns multiple paths', () => {
    const text = '{"orion_action":"media","success":true,"type":"image","paths":["/a.png","/b.png","/c.png"],"metadata":{}}'
    const result = extractOrionActionFromBash(text)
    expect(result).not.toBeNull()
    expect(result!.paths).toEqual(['/a.png', '/b.png', '/c.png'])
  })
})

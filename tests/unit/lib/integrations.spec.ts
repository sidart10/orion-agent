import { describe, it, expect } from 'vitest'
import {
  INTEGRATIONS,
  getIntegration,
  type Integration,
} from '@/lib/integrations'

describe('Integration Registry', () => {
  describe('INTEGRATIONS', () => {
    it('contains gmail, googlecalendar, slack', () => {
      expect(INTEGRATIONS.gmail).toBeDefined()
      expect(INTEGRATIONS.googlecalendar).toBeDefined()
      expect(INTEGRATIONS.slack).toBeDefined()
    })

    it('every integration has required fields', () => {
      for (const [slug, integration] of Object.entries(INTEGRATIONS)) {
        expect(integration.slug).toBe(slug)
        expect(integration.displayName).toBeTruthy()
        expect(integration.description).toBeTruthy()
        expect(integration.iconifyIcon).toMatch(/^(logos:|simple-icons:|lucide:)/)
        expect(integration.fallbackIcon).toMatch(/^lucide:/)
        expect(integration.category).toBeTruthy()
      }
    })
  })

  describe('getIntegration', () => {
    it('returns integration by slug', () => {
      const gmail = getIntegration('gmail')
      expect(gmail).toBeDefined()
      expect(gmail!.displayName).toBe('Gmail')
      expect(gmail!.iconifyIcon).toBe('logos:google-gmail')
    })

    it('is case-insensitive', () => {
      expect(getIntegration('GMAIL')).toEqual(getIntegration('gmail'))
      expect(getIntegration('Slack')).toEqual(getIntegration('slack'))
    })

    it('returns undefined for unknown slug', () => {
      expect(getIntegration('unknown')).toBeUndefined()
      expect(getIntegration('')).toBeUndefined()
    })
  })


  // =========================================================================
  // RED TESTS: Whitelabel Sprint Phase 1 — 27-Entry Registry Expansion
  // =========================================================================
  describe('Whitelabel Sprint: 27-Entry Registry', () => {
    // -----------------------------------------------------------------------
    // 1. Registry size
    // -----------------------------------------------------------------------
    it('has at least 27 entries', () => {
      expect(Object.keys(INTEGRATIONS).length).toBeGreaterThanOrEqual(27)
    })

    // -----------------------------------------------------------------------
    // 2. All 27+ slugs exist
    // -----------------------------------------------------------------------
    const EXPECTED_SLUGS = [
      // Original 6
      'gmail', 'googlecalendar', 'slack', 'todoist', 'notion', 'github',
      // Google Workspace expansion
      'googledrive', 'googledocs', 'googlesheets', 'googlemeet',
      'googlephotos', 'googletasks',
      // Google Ads / Analytics / Search
      'googleads', 'googlebigquery', 'google_search_console', 'googleslides',
      'google_maps', 'googlesuper',
      // Social media
      'twitter', 'reddit', 'facebook', 'instagram',
      // Microsoft
      'outlook',
      // CRM
      'hubspot',
      // AI / Media / Data
      'elevenlabs', 'heygen', 'fal_ai', 'perplexityai', 'firecrawl',
    ] as const

    it.each(EXPECTED_SLUGS)('contains slug "%s"', (slug) => {
      expect(INTEGRATIONS[slug]).toBeDefined()
      expect(INTEGRATIONS[slug]?.slug).toBe(slug)
    })

    // -----------------------------------------------------------------------
    // 3. authType field exists on all entries
    // -----------------------------------------------------------------------
    it('every integration has an authType field', () => {
      for (const [slug, integration] of Object.entries(INTEGRATIONS)) {
        expect(
          (integration as Integration & { authType?: string }).authType,
          `${slug} is missing authType`
        ).toBeDefined()
      }
    })

    it('authType is either OAUTH2 or API_KEY', () => {
      for (const [slug, integration] of Object.entries(INTEGRATIONS)) {
        const authType = (integration as Integration & { authType?: string }).authType
        expect(
          ['OAUTH2', 'API_KEY'].includes(authType!),
          `${slug} has invalid authType: ${authType}`
        ).toBe(true)
      }
    })

    // -----------------------------------------------------------------------
    // 4. New categories exist
    // -----------------------------------------------------------------------
    it('"ai" category includes AI integrations', () => {
      const ai = Object.values(INTEGRATIONS).filter(i => i.category === 'ai')
      expect(ai.length).toBeGreaterThanOrEqual(4)
      const slugs = ai.map(i => i.slug)
      expect(slugs).toContain('elevenlabs')
      expect(slugs).toContain('heygen')
      expect(slugs).toContain('fal_ai')
      expect(slugs).toContain('perplexityai')
    })

    it('"media" category includes media integrations', () => {
      const media = Object.values(INTEGRATIONS).filter(i => i.category === 'media')
      expect(media.length).toBeGreaterThanOrEqual(1)
      const slugs = media.map(i => i.slug)
      expect(slugs).toContain('googlephotos')
    })

    it('"data" category includes data integrations', () => {
      const data = Object.values(INTEGRATIONS).filter(i => i.category === 'data')
      expect(data.length).toBeGreaterThanOrEqual(3)
      const slugs = data.map(i => i.slug)
      expect(slugs).toContain('googleads')
      expect(slugs).toContain('googlebigquery')
      expect(slugs).toContain('firecrawl')
    })

    describe('OAuth vs API_KEY classification', () => {
      const OAUTH2_SLUGS = ['gmail', 'slack', 'twitter'] as const
      const API_KEY_SLUGS = ['elevenlabs', 'heygen', 'fal_ai', 'perplexityai', 'firecrawl'] as const

      it.each(OAUTH2_SLUGS)('%s is OAUTH2', (slug) => {
        const integration = INTEGRATIONS[slug] as Integration & { authType?: string }
        expect(integration).toBeDefined()
        expect(integration.authType).toBe('OAUTH2')
      })

      it.each(API_KEY_SLUGS)('%s is API_KEY', (slug) => {
        const integration = INTEGRATIONS[slug] as Integration & { authType?: string }
        expect(integration).toBeDefined()
        expect(integration.authType).toBe('API_KEY')
      })
    })

    // -----------------------------------------------------------------------
    // 7. iconifyIcon format for new entries
    // -----------------------------------------------------------------------
    it('new entries have valid iconify icon patterns', () => {
      const newSlugs = EXPECTED_SLUGS.filter(
        s => !['gmail', 'googlecalendar', 'slack', 'todoist', 'notion', 'github'].includes(s)
      )
      for (const slug of newSlugs) {
        const integration = INTEGRATIONS[slug]
        expect(integration, `${slug} not found in registry`).toBeDefined()
        expect(
          integration?.iconifyIcon,
          `${slug} iconifyIcon should start with logos:, simple-icons:, or lucide:`
        ).toMatch(/^(logos:|simple-icons:|lucide:)/)
      }
    })
  })
})

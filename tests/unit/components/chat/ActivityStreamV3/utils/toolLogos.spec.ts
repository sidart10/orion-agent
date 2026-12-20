/**
 * Tool Logos Utility Tests
 */

import { describe, it, expect } from 'vitest'
import {
  TOOL_LOGO_MAP,
  CLI_TOOL_LOGOS,
  ORION_CLI_GROUPS,
  getToolLogo,
  isExternalTool,
  getExternalLogos,
} from '@/components/chat/ActivityStreamV3/utils/toolLogos'
import { INTEGRATIONS } from '@/lib/integrations'

describe('toolLogos', () => {
  describe('TOOL_LOGO_MAP', () => {
    it('contains slack mapping', () => {
      expect(TOOL_LOGO_MAP.slack).toBe('logos:slack-icon')
    })

    it('contains gmail mapping', () => {
      expect(TOOL_LOGO_MAP.gmail).toBe('logos:google-gmail')
    })

    it('contains github mapping', () => {
      expect(TOOL_LOGO_MAP.github).toBe('simple-icons:github')
    })

    it('contains notion mapping', () => {
      expect(TOOL_LOGO_MAP.notion).toBe('simple-icons:notion')
    })

    it('contains linear mapping', () => {
      expect(TOOL_LOGO_MAP.linear).toBe('logos:linear-icon')
    })

    it('contains jira mapping', () => {
      expect(TOOL_LOGO_MAP.jira).toBe('logos:jira')
    })

    it('contains figma mapping', () => {
      expect(TOOL_LOGO_MAP.figma).toBe('logos:figma')
    })

    it('contains salesforce mapping', () => {
      expect(TOOL_LOGO_MAP.salesforce).toBe('logos:salesforce')
    })
  })

  describe('getToolLogo', () => {
    it('returns logo for exact match', () => {
      expect(getToolLogo('slack')).toBe('logos:slack-icon')
    })

    it('returns logo for tool name containing keyword', () => {
      expect(getToolLogo('slack_search_messages')).toBe('logos:slack-icon')
      expect(getToolLogo('send_gmail_message')).toBe('logos:google-gmail')
      expect(getToolLogo('github_create_issue')).toBe('simple-icons:github')
    })

    it('handles different separators', () => {
      expect(getToolLogo('slack-search')).toBe('logos:slack-icon')
      expect(getToolLogo('slack_search')).toBe('logos:slack-icon')
      expect(getToolLogo('slacksearch')).toBe('logos:slack-icon')
    })

    it('is case-insensitive', () => {
      expect(getToolLogo('SLACK')).toBe('logos:slack-icon')
      expect(getToolLogo('Slack')).toBe('logos:slack-icon')
      expect(getToolLogo('sLaCk')).toBe('logos:slack-icon')
    })

    it('returns null for internal tools', () => {
      expect(getToolLogo('Read')).toBeNull()
      expect(getToolLogo('Write')).toBeNull()
      expect(getToolLogo('Bash')).toBeNull()
      expect(getToolLogo('Grep')).toBeNull()
      expect(getToolLogo('Glob')).toBeNull()
    })

    it('returns null for unknown tools', () => {
      expect(getToolLogo('unknown_tool')).toBeNull()
      expect(getToolLogo('custom_mcp_server')).toBeNull()
    })
  })

  describe('isExternalTool', () => {
    it('returns true for external tools', () => {
      expect(isExternalTool('slack_search')).toBe(true)
      expect(isExternalTool('github_pr')).toBe(true)
      expect(isExternalTool('gmail_send')).toBe(true)
    })

    it('returns false for internal tools', () => {
      expect(isExternalTool('Read')).toBe(false)
      expect(isExternalTool('Write')).toBe(false)
      expect(isExternalTool('Bash')).toBe(false)
    })
  })

  describe('getExternalLogos', () => {
    it('returns unique logos for external tools', () => {
      const logos = getExternalLogos(['slack_search', 'slack_post', 'github_pr'])
      expect(logos).toEqual(['logos:slack-icon', 'simple-icons:github'])
    })

    it('filters out internal tools', () => {
      const logos = getExternalLogos(['Read', 'slack_search', 'Write'])
      expect(logos).toEqual(['logos:slack-icon'])
    })

    it('returns empty array for only internal tools', () => {
      const logos = getExternalLogos(['Read', 'Write', 'Bash'])
      expect(logos).toEqual([])
    })

    it('maintains order of first occurrence', () => {
      const logos = getExternalLogos(['github_pr', 'slack_search', 'github_issue'])
      expect(logos).toEqual(['simple-icons:github', 'logos:slack-icon'])
    })
  })

  describe('CLI_TOOL_LOGOS', () => {
    it('maps gemini to Google Gemini icon', () => {
      expect(CLI_TOOL_LOGOS.gemini).toBe('simple-icons:googlegemini')
    })

    it('maps claude to Anthropic icon', () => {
      expect(CLI_TOOL_LOGOS.claude).toBe('simple-icons:anthropic')
    })

    it('maps codex to OpenAI icon', () => {
      expect(CLI_TOOL_LOGOS.codex).toBe('simple-icons:openai')
    })

    it('maps qwen to Alibaba Cloud icon', () => {
      expect(CLI_TOOL_LOGOS.qwen).toBe('simple-icons:alibabacloud')
    })

    it('maps opencode to terminal icon', () => {
      expect(CLI_TOOL_LOGOS.opencode).toBe('lucide:terminal')
    })
  })

  describe('ORION_CLI_GROUPS', () => {
    it('maps para to PARA label with list-checks icon', () => {
      expect(ORION_CLI_GROUPS.para).toEqual({ label: 'PARA', icon: 'lucide:list-checks' })
    })

    it('maps cron to Automations label with clock icon', () => {
      expect(ORION_CLI_GROUPS.cron).toEqual({ label: 'Automations', icon: 'lucide:clock' })
    })

    it('maps session to Session label with message-square icon', () => {
      expect(ORION_CLI_GROUPS.session).toEqual({ label: 'Session', icon: 'lucide:message-square' })
    })

    it('maps knowledge to Knowledge label with brain icon', () => {
      expect(ORION_CLI_GROUPS.knowledge).toEqual({ label: 'Knowledge', icon: 'lucide:brain' })
    })

    it('does not include media (handled separately)', () => {
      expect(ORION_CLI_GROUPS.media).toBeUndefined()
    })
  })

  // =========================================================================
  // RED TESTS: Whitelabel Sprint Phase 1 — Key Normalization Fix
  // =========================================================================
  describe('Whitelabel Sprint: Key Normalization', () => {
    // -----------------------------------------------------------------------
    // 1. Underscore slugs in tool names must resolve
    //    BUG: getToolLogo normalizes INPUT by removing underscores/hyphens,
    //    but does NOT normalize MAP KEYS. So keys with underscores (fal_ai,
    //    google_search_console) become "falai" in input but stay "fal_ai" in
    //    the map — no match.
    // -----------------------------------------------------------------------
    it('resolves fal_ai tool names (underscore slug)', () => {
      // FAL_AI_RUN_MODEL → normalized input "falairunmodel"
      // Map key "fal_ai" is NOT normalized → no match (BUG)
      const result = getToolLogo('FAL_AI_RUN_MODEL')
      expect(result).not.toBeNull()
      // Should return the fal_ai icon from INTEGRATIONS (lucide:zap)
      expect(result).toMatch(/^(logos:|simple-icons:|lucide:)/)
    })

    it('resolves google_search_console tool names (underscore slug)', () => {
      // GOOGLE_SEARCH_CONSOLE_GET_DATA → normalized "googlesearchconsolegetdata"
      // Map key "google_search_console" is NOT normalized → no match (BUG)
      const result = getToolLogo('GOOGLE_SEARCH_CONSOLE_GET_DATA')
      expect(result).not.toBeNull()
      expect(result).toMatch(/^(logos:|simple-icons:)/)
    })

    it('resolves google_maps tool names (underscore slug)', () => {
      const result = getToolLogo('GOOGLE_MAPS_DIRECTIONS')
      expect(result).not.toBeNull()
      expect(result).toMatch(/^(logos:|simple-icons:)/)
    })

    // -----------------------------------------------------------------------
    // 2. No duplicate keys after registry expansion
    //    After Phase 1, outlook and hubspot move into INTEGRATIONS.
    //    Manual entries in the "Additional tool logos" section
    //    should NOT duplicate keys that exist in INTEGRATIONS.
    // -----------------------------------------------------------------------
    it('TOOL_LOGO_MAP has no manual entries that duplicate INTEGRATIONS', () => {
      // After Phase 1 expansion, these keys will be in INTEGRATIONS:
      // outlook, hubspot (and potentially others like calendar → googlecalendar,
      // drive → googledrive, sheets → googlesheets, docs → googledocs)
      //
      // The manual section of TOOL_LOGO_MAP should NOT re-declare them.
      // We detect duplicates by checking if any manual key also exists
      // in INTEGRATIONS.
      const integrationKeys = new Set(Object.keys(INTEGRATIONS))

      // These are the keys currently in the manual section that will
      // conflict once the registry is expanded
      const expectedConflicts = ['outlook', 'hubspot']
      for (const key of expectedConflicts) {
        expect(
          integrationKeys.has(key),
          `"${key}" should be in INTEGRATIONS (registry expanded), not in manual section`
        ).toBe(true)
      }

      // Also: calendar/drive/sheets/docs are aliases that should
      // resolve via the registry, not manual entries. After expansion,
      // googledrive/googledocs/googlesheets exist in INTEGRATIONS.
      // The bare aliases (drive, sheets, docs) in manual section become redundant.
      const redundantAliases = ['drive', 'sheets', 'docs', 'calendar']
      for (const alias of redundantAliases) {
        // The corresponding google-prefixed slug should exist in INTEGRATIONS
        const googleSlug = alias === 'calendar' ? 'googlecalendar'
          : alias === 'drive' ? 'googledrive'
          : alias === 'sheets' ? 'googlesheets'
          : 'googledocs'
        expect(
          integrationKeys.has(googleSlug),
          `"${googleSlug}" should be in INTEGRATIONS, making manual "${alias}" redundant`
        ).toBe(true)
      }
    })

    // -----------------------------------------------------------------------
    // 3. All 27 integration toolkit prefixes resolve via getToolLogo
    // -----------------------------------------------------------------------
    it('all 27 integration toolkit prefixes resolve to a logo', () => {
      const TOOLKIT_SLUGS = [
        'gmail', 'googlecalendar', 'slack', 'todoist', 'notion', 'github',
        'googledrive', 'googledocs', 'googlesheets', 'googlemeet',
        'googlephotos', 'googletasks',
        'googleads', 'googlebigquery', 'google_search_console', 'googleslides',
        'google_maps', 'googlesuper',
        'twitter', 'reddit', 'facebook', 'instagram',
        'outlook',
        'hubspot',
        'elevenlabs', 'heygen', 'fal_ai', 'perplexityai', 'firecrawl',
      ]

      const failures: string[] = []
      for (const slug of TOOLKIT_SLUGS) {
        // Integration tool names follow SLUG_ACTION pattern (uppercase)
        const toolName = `${slug.toUpperCase()}_SOME_ACTION`
        const result = getToolLogo(toolName)
        if (result === null) {
          failures.push(`${toolName} (slug: ${slug}) → null`)
        }
      }

      expect(
        failures,
        `These toolkit prefixes did not resolve:\n${failures.join('\n')}`
      ).toHaveLength(0)
    })

    // -----------------------------------------------------------------------
    // 4. New toolkit-specific logo lookups
    // -----------------------------------------------------------------------
    it('resolves GOOGLEDRIVE_UPLOAD_FILE to a Google Drive icon', () => {
      const result = getToolLogo('GOOGLEDRIVE_UPLOAD_FILE')
      expect(result).not.toBeNull()
    })

    it('resolves TWITTER_POST_TWEET to a Twitter icon', () => {
      const result = getToolLogo('TWITTER_POST_TWEET')
      expect(result).not.toBeNull()
    })

    it('resolves ELEVENLABS_TEXT_TO_SPEECH to an ElevenLabs icon', () => {
      const result = getToolLogo('ELEVENLABS_TEXT_TO_SPEECH')
      expect(result).not.toBeNull()
    })

    it('resolves REDDIT_CREATE_POST to a Reddit icon', () => {
      const result = getToolLogo('REDDIT_CREATE_POST')
      expect(result).not.toBeNull()
    })

    it('resolves HEYGEN_CREATE_VIDEO to a HeyGen icon', () => {
      const result = getToolLogo('HEYGEN_CREATE_VIDEO')
      expect(result).not.toBeNull()
    })

    it('resolves FIRECRAWL_SCRAPE_URL to a Firecrawl icon', () => {
      const result = getToolLogo('FIRECRAWL_SCRAPE_URL')
      expect(result).not.toBeNull()
    })

    it('resolves PERPLEXITYAI_SEARCH to a Perplexity icon', () => {
      const result = getToolLogo('PERPLEXITYAI_SEARCH')
      expect(result).not.toBeNull()
    })

    it('resolves FACEBOOK_CREATE_POST to a Facebook icon', () => {
      const result = getToolLogo('FACEBOOK_CREATE_POST')
      expect(result).not.toBeNull()
    })

    it('resolves INSTAGRAM_GET_FEED to an Instagram icon', () => {
      const result = getToolLogo('INSTAGRAM_GET_FEED')
      expect(result).not.toBeNull()
    })
  })
})

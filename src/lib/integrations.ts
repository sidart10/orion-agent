/**
 * Integration Registry
 *
 * Central source of truth for all external service integrations.
 * Maps toolkit slugs to brand icons, display names, and descriptions.
 * Used by ConnectionsSection, catalog reconciler, and toolLogos.
 *
 * @module lib/integrations
 */

export interface Integration {
  /** Service toolkit slug (e.g., 'gmail', 'slack') */
  slug: string
  /** User-facing display name (e.g., 'Gmail', 'Slack') */
  displayName: string
  /** Short description of what this integration does */
  description: string
  /** Iconify icon name for brand logo */
  iconifyIcon: string
  /** Fallback Lucide icon name if brand logo fails */
  fallbackIcon: string
  /** Category for grouping in UI */
  category: 'communication' | 'social' | 'productivity' | 'development' | 'design' | 'crm' | 'ai' | 'media' | 'search' | 'data'
  /** OAuth type for this integration */
  authType: 'OAUTH2' | 'API_KEY'
}

export const INTEGRATIONS: Record<string, Integration> = {
  gmail: {
    slug: 'gmail',
    displayName: 'Gmail',
    description: 'Read, send, and search emails',
    iconifyIcon: 'logos:google-gmail',
    fallbackIcon: 'lucide:mail',
    category: 'communication',
    authType: 'OAUTH2',
  },
  googlecalendar: {
    slug: 'googlecalendar',
    displayName: 'Google Calendar',
    description: 'View and manage calendar events',
    iconifyIcon: 'logos:google-calendar',
    fallbackIcon: 'lucide:calendar',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  slack: {
    slug: 'slack',
    displayName: 'Slack',
    description: 'Send messages and manage channels',
    iconifyIcon: 'logos:slack-icon',
    fallbackIcon: 'lucide:message-square',
    category: 'communication',
    authType: 'OAUTH2',
  },
  todoist: {
    slug: 'todoist',
    displayName: 'Todoist',
    description: 'Manage tasks and projects',
    iconifyIcon: 'simple-icons:todoist',
    fallbackIcon: 'lucide:check-square',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  notion: {
    slug: 'notion',
    displayName: 'Notion',
    description: 'Access pages, databases, and notes',
    iconifyIcon: 'simple-icons:notion',
    fallbackIcon: 'lucide:file-text',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  github: {
    slug: 'github',
    displayName: 'GitHub',
    description: 'Issues, pull requests, and repositories',
    iconifyIcon: 'simple-icons:github',
    fallbackIcon: 'lucide:git-branch',
    category: 'development',
    authType: 'OAUTH2',
  },
  googledrive: {
    slug: 'googledrive',
    displayName: 'Google Drive',
    description: 'Access and manage files in Drive',
    iconifyIcon: 'logos:google-drive',
    fallbackIcon: 'lucide:hard-drive',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  googledocs: {
    slug: 'googledocs',
    displayName: 'Google Docs',
    description: 'Read and edit documents',
    iconifyIcon: 'logos:google-docs',
    fallbackIcon: 'lucide:file-text',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  googlesheets: {
    slug: 'googlesheets',
    displayName: 'Google Sheets',
    description: 'Read, write, and analyze spreadsheets',
    iconifyIcon: 'logos:google-sheets',
    fallbackIcon: 'lucide:table',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  googlemeet: {
    slug: 'googlemeet',
    displayName: 'Google Meet',
    description: 'Schedule and manage video meetings',
    iconifyIcon: 'logos:google-meet',
    fallbackIcon: 'lucide:video',
    category: 'communication',
    authType: 'OAUTH2',
  },
  googlephotos: {
    slug: 'googlephotos',
    displayName: 'Google Photos',
    description: 'Access and organize photos',
    iconifyIcon: 'logos:google-photos',
    fallbackIcon: 'lucide:image',
    category: 'media',
    authType: 'OAUTH2',
  },
  googletasks: {
    slug: 'googletasks',
    displayName: 'Google Tasks',
    description: 'Manage tasks and to-do lists',
    iconifyIcon: 'logos:google-tasks',
    fallbackIcon: 'lucide:check-square',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  googleads: {
    slug: 'googleads',
    displayName: 'Google Ads',
    description: 'Manage advertising campaigns',
    iconifyIcon: 'logos:google-ads',
    fallbackIcon: 'lucide:megaphone',
    category: 'data',
    authType: 'OAUTH2',
  },
  googlebigquery: {
    slug: 'googlebigquery',
    displayName: 'Google BigQuery',
    description: 'Query and analyze large datasets',
    iconifyIcon: 'logos:google-bigquery',
    fallbackIcon: 'lucide:database',
    category: 'data',
    authType: 'OAUTH2',
  },
  google_search_console: {
    slug: 'google_search_console',
    displayName: 'Google Search Console',
    description: 'Monitor search performance',
    iconifyIcon: 'logos:google-search-console',
    fallbackIcon: 'lucide:search',
    category: 'search',
    authType: 'OAUTH2',
  },
  googleslides: {
    slug: 'googleslides',
    displayName: 'Google Slides',
    description: 'Create and edit presentations',
    iconifyIcon: 'logos:google-slides',
    fallbackIcon: 'lucide:presentation',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  google_maps: {
    slug: 'google_maps',
    displayName: 'Google Maps',
    description: 'Search places and get directions',
    iconifyIcon: 'logos:google-maps',
    fallbackIcon: 'lucide:map-pin',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  googlesuper: {
    slug: 'googlesuper',
    displayName: 'Google Workspace',
    description: 'Unified Google Workspace access',
    iconifyIcon: 'logos:google-icon',
    fallbackIcon: 'lucide:layout-grid',
    category: 'productivity',
    authType: 'OAUTH2',
  },
  twitter: {
    slug: 'twitter',
    displayName: 'X (Twitter)',
    description: 'Post tweets and search conversations',
    iconifyIcon: 'simple-icons:x',
    fallbackIcon: 'lucide:at-sign',
    category: 'social',
    authType: 'OAUTH2',
  },
  reddit: {
    slug: 'reddit',
    displayName: 'Reddit',
    description: 'Browse and post on Reddit',
    iconifyIcon: 'logos:reddit-icon',
    fallbackIcon: 'lucide:message-circle',
    category: 'social',
    authType: 'OAUTH2',
  },
  facebook: {
    slug: 'facebook',
    displayName: 'Facebook',
    description: 'Manage pages and posts',
    iconifyIcon: 'logos:facebook',
    fallbackIcon: 'lucide:thumbs-up',
    category: 'social',
    authType: 'OAUTH2',
  },
  instagram: {
    slug: 'instagram',
    displayName: 'Instagram',
    description: 'Manage posts and stories',
    iconifyIcon: 'logos:instagram-icon',
    fallbackIcon: 'lucide:camera',
    category: 'social',
    authType: 'OAUTH2',
  },
  outlook: {
    slug: 'outlook',
    displayName: 'Outlook',
    description: 'Read and send emails via Outlook',
    iconifyIcon: 'logos:microsoft-outlook',
    fallbackIcon: 'lucide:mail',
    category: 'communication',
    authType: 'OAUTH2',
  },
  hubspot: {
    slug: 'hubspot',
    displayName: 'HubSpot',
    description: 'CRM contacts, deals, and pipelines',
    iconifyIcon: 'logos:hubspot',
    fallbackIcon: 'lucide:users',
    category: 'crm',
    authType: 'OAUTH2',
  },
  elevenlabs: {
    slug: 'elevenlabs',
    displayName: 'ElevenLabs',
    description: 'Text-to-speech and voice generation',
    iconifyIcon: 'simple-icons:elevenlabs',
    fallbackIcon: 'lucide:audio-waveform',
    category: 'ai',
    authType: 'API_KEY',
  },
  heygen: {
    slug: 'heygen',
    displayName: 'HeyGen',
    description: 'AI video generation',
    iconifyIcon: 'logos:heygen-icon',
    fallbackIcon: 'lucide:video',
    category: 'ai',
    authType: 'API_KEY',
  },
  fal_ai: {
    slug: 'fal_ai',
    displayName: 'fal.ai',
    description: 'Run ML models in the cloud',
    iconifyIcon: 'lucide:zap',
    fallbackIcon: 'lucide:cpu',
    category: 'ai',
    authType: 'API_KEY',
  },
  perplexityai: {
    slug: 'perplexityai',
    displayName: 'Perplexity',
    description: 'AI-powered search and research',
    iconifyIcon: 'logos:perplexity-icon',
    fallbackIcon: 'lucide:search',
    category: 'ai',
    authType: 'API_KEY',
  },
  firecrawl: {
    slug: 'firecrawl',
    displayName: 'Firecrawl',
    description: 'Web scraping and content extraction',
    iconifyIcon: 'logos:firecrawl-icon',
    fallbackIcon: 'lucide:flame',
    category: 'data',
    authType: 'API_KEY',
  },
}

/**
 * Get integration metadata by slug.
 * Case-insensitive lookup.
 */
export function getIntegration(slug: string): Integration | undefined {
  return INTEGRATIONS[slug.toLowerCase()]
}


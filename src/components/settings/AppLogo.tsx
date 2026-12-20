'use client'

import React from 'react'
import { cn } from '@/lib/utils'
import { Icon } from '@iconify/react/offline'
import type { IconifyIcon } from '@iconify/types'

// Bundled SVG icon data -- offline-safe, ~300 bytes each
import gmailIcon from '@iconify-icons/simple-icons/gmail'
import googlecalendarIcon from '@iconify-icons/simple-icons/googlecalendar'
import googledriveIcon from '@iconify-icons/simple-icons/googledrive'
import googlesheetsIcon from '@iconify-icons/simple-icons/googlesheets'
import googledocsIcon from '@iconify-icons/simple-icons/googledocs'
import slackIcon from '@iconify-icons/simple-icons/slack'
import githubIcon from '@iconify-icons/simple-icons/github'
import notionIcon from '@iconify-icons/simple-icons/notion'
import linearIcon from '@iconify-icons/simple-icons/linear'
import todoistIcon from '@iconify-icons/simple-icons/todoist'
import trelloIcon from '@iconify-icons/simple-icons/trello'
import asanaIcon from '@iconify-icons/simple-icons/asana'
import jiraIcon from '@iconify-icons/simple-icons/jira'
import discordIcon from '@iconify-icons/simple-icons/discord'
import xIcon from '@iconify-icons/simple-icons/x'
import spotifyIcon from '@iconify-icons/simple-icons/spotify'
import zoomIcon from '@iconify-icons/simple-icons/zoom'
import dropboxIcon from '@iconify-icons/simple-icons/dropbox'
import airtableIcon from '@iconify-icons/simple-icons/airtable'
import hubspotIcon from '@iconify-icons/simple-icons/hubspot'
import stripeIcon from '@iconify-icons/simple-icons/stripe'
import twilioIcon from '@iconify-icons/simple-icons/twilio'
import figmaIcon from '@iconify-icons/simple-icons/figma'
import shopifyIcon from '@iconify-icons/simple-icons/shopify'

interface AppLogoProps {
  slug: string
  meta?: { name: string; logo: string }
  size?: 'sm' | 'md'
  className?: string
}

/**
 * Offline-bundled brand SVG icons with official brand colors.
 * Priority 2 fallback: after service meta.logo, before KNOWN_SERVICES letter box.
 */
const SLUG_TO_ICON: Record<string, { icon: IconifyIcon; color: string }> = {
  gmail:          { icon: gmailIcon,          color: '#EA4335' },
  googlecalendar: { icon: googlecalendarIcon, color: '#4285F4' },
  googledrive:    { icon: googledriveIcon,    color: '#4285F4' },
  googlesheets:   { icon: googlesheetsIcon,   color: '#0F9D58' },
  googledocs:     { icon: googledocsIcon,     color: '#4285F4' },
  slack:          { icon: slackIcon,          color: '#E01E5A' },
  github:         { icon: githubIcon,         color: '#FFFFFF' },
  notion:         { icon: notionIcon,         color: '#FFFFFF' },
  linear:         { icon: linearIcon,         color: '#5E6AD2' },
  todoist:        { icon: todoistIcon,        color: '#E44332' },
  trello:         { icon: trelloIcon,         color: '#0052CC' },
  asana:          { icon: asanaIcon,          color: '#F06A6A' },
  jira:           { icon: jiraIcon,           color: '#0052CC' },
  discord:        { icon: discordIcon,        color: '#5865F2' },
  twitter:        { icon: xIcon,             color: '#FFFFFF' },
  spotify:        { icon: spotifyIcon,        color: '#1DB954' },
  zoom:           { icon: zoomIcon,           color: '#0B5CFF' },
  dropbox:        { icon: dropboxIcon,        color: '#0061FF' },
  airtable:       { icon: airtableIcon,       color: '#18BFFF' },
  hubspot:        { icon: hubspotIcon,        color: '#FF7A59' },
  stripe:         { icon: stripeIcon,         color: '#635BFF' },
  twilio:         { icon: twilioIcon,         color: '#F22F46' },
  figma:          { icon: figmaIcon,          color: '#F24E1E' },
  shopify:        { icon: shopifyIcon,        color: '#7AB55C' },
}

/**
 * Brand-colored fallback for common service slugs.
 * bg = background color, fg = text color, label = display initial(s).
 */
const KNOWN_SERVICES: Record<string, { bg: string; fg: string; label: string; name: string }> = {
  gmail: { bg: 'bg-red-600', fg: 'text-white', label: 'G', name: 'Gmail' },
  googlecalendar: { bg: 'bg-blue-600', fg: 'text-white', label: 'C', name: 'Google Calendar' },
  googledrive: { bg: 'bg-yellow-500', fg: 'text-white', label: 'D', name: 'Google Drive' },
  googlesheets: { bg: 'bg-green-600', fg: 'text-white', label: 'S', name: 'Google Sheets' },
  googledocs: { bg: 'bg-blue-500', fg: 'text-white', label: 'D', name: 'Google Docs' },
  slack: { bg: 'bg-purple-700', fg: 'text-white', label: 'S', name: 'Slack' },
  github: { bg: 'bg-gray-900', fg: 'text-white', label: 'GH', name: 'GitHub' },
  notion: { bg: 'bg-neutral-900', fg: 'text-white', label: 'N', name: 'Notion' },
  linear: { bg: 'bg-indigo-600', fg: 'text-white', label: 'L', name: 'Linear' },
  todoist: { bg: 'bg-red-500', fg: 'text-white', label: 'T', name: 'Todoist' },
  trello: { bg: 'bg-blue-500', fg: 'text-white', label: 'T', name: 'Trello' },
  asana: { bg: 'bg-rose-500', fg: 'text-white', label: 'A', name: 'Asana' },
  jira: { bg: 'bg-blue-700', fg: 'text-white', label: 'J', name: 'Jira' },
  discord: { bg: 'bg-indigo-500', fg: 'text-white', label: 'D', name: 'Discord' },
  twitter: { bg: 'bg-sky-500', fg: 'text-white', label: 'X', name: 'X (Twitter)' },
  spotify: { bg: 'bg-green-500', fg: 'text-white', label: 'S', name: 'Spotify' },
  zoom: { bg: 'bg-blue-500', fg: 'text-white', label: 'Z', name: 'Zoom' },
  dropbox: { bg: 'bg-blue-600', fg: 'text-white', label: 'D', name: 'Dropbox' },
  airtable: { bg: 'bg-teal-500', fg: 'text-white', label: 'A', name: 'Airtable' },
  hubspot: { bg: 'bg-orange-500', fg: 'text-white', label: 'H', name: 'HubSpot' },
  stripe: { bg: 'bg-violet-600', fg: 'text-white', label: '$', name: 'Stripe' },
  twilio: { bg: 'bg-red-500', fg: 'text-white', label: 'TW', name: 'Twilio' },
  figma: { bg: 'bg-fuchsia-600', fg: 'text-white', label: 'F', name: 'Figma' },
  shopify: { bg: 'bg-green-600', fg: 'text-white', label: 'SH', name: 'Shopify' },
}

export function AppLogo({ slug, meta, size = 'sm', className }: AppLogoProps) {
  const sizeClass = size === 'sm' ? 'w-5 h-5' : 'w-6 h-6'
  const [logoError, setLogoError] = React.useState(false)

  // Priority 1: Real logo from service metadata
  if (meta?.logo && !logoError) {
    return (
      <img
        src={meta.logo}
        alt={meta.name}
        className={cn(sizeClass, 'object-contain', className)}
        loading="lazy"
        onError={() => setLogoError(true)}
      />
    )
  }

  // Priority 2: Bundled brand SVG icon with official color
  const iconData = SLUG_TO_ICON[slug]
  if (iconData) {
    return (
      <Icon
        icon={iconData.icon}
        className={cn(sizeClass, className)}
        style={{ color: iconData.color }}
        aria-hidden="true"
      />
    )
  }

  // Priority 3: Brand-colored letter box for known services
  const known = KNOWN_SERVICES[slug]
  if (known) {
    return (
      <div
        className={cn(
          sizeClass,
          known.bg,
          known.fg,
          'text-[9px] font-semibold flex items-center justify-center rounded-xs',
          className,
        )}
        title={known.name}
      >
        {known.label}
      </div>
    )
  }

  // Priority 4: Generic letter box for unknown services
  return (
    <div
      className={cn(
        sizeClass,
        'bg-orion-surface text-orion-fg-muted text-[10px] font-mono flex items-center justify-center border border-orion-border',
        className,
      )}
      title={slug}
    >
      {(slug || '?')[0].toUpperCase()}
    </div>
  )
}

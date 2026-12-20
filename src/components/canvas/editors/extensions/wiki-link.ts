/**
 * WikiLink — Tiptap Mark Extension
 *
 * Provides [[wiki-link]] syntax with autocomplete for PARA entities.
 * Uses @tiptap/suggestion (shared with SlashCommands) for the popup.
 *
 * - Stores entity ID as data-entity-id (survives renames)
 * - Stores entity type as data-entity-type
 * - Click handler navigates to the linked entity
 */

import { Mark, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import Suggestion, { type SuggestionOptions } from '@tiptap/suggestion'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'

import {
  WikiLinkAutocomplete,
  type WikiLinkAutocompleteRef,
} from '../WikiLinkAutocomplete'
import type { ParaEntityRef } from '@/hooks/useParaEntityIndex'

// ─── Plugin Keys ────────────────────────────────────────────

const wikiLinkPluginKey = new PluginKey('wikiLink')
const wikiLinkClickPluginKey = new PluginKey('wikiLinkClick')

// ─── Shared State ───────────────────────────────────────────

// The search function is injected at runtime by the component
// that registers this extension (via editor.storage)
type SearchFn = (query: string) => Promise<ParaEntityRef[]>

// ─── Extension ──────────────────────────────────────────────

export const WikiLink = Mark.create({
  name: 'wikiLink',

  inclusive: false,
  excludes: '',

  addAttributes() {
    return {
      entityId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-entity-id'),
        renderHTML: (attrs) => {
          if (!attrs.entityId) return {}
          return { 'data-entity-id': attrs.entityId }
        },
      },
      entityType: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-entity-type'),
        renderHTML: (attrs) => {
          if (!attrs.entityType) return {}
          return { 'data-entity-type': attrs.entityType }
        },
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label'),
        renderHTML: (attrs) => {
          if (!attrs.label) return {}
          return { 'data-label': attrs.label }
        },
      },
    }
  },

  addStorage() {
    return {
      searchFn: null as SearchFn | null,
    }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-entity-id]',
      },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        class: 'wiki-link',
        style:
          'color: var(--color-orion-gold); cursor: pointer; text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px;',
      }),
      0,
    ]
  },

  addProseMirrorPlugins() {
    const editor = this.editor

    return [
      // ─── Suggestion Plugin (autocomplete on '[[') ─────
      Suggestion<ParaEntityRef>({
        editor,
        char: '[[',
        pluginKey: wikiLinkPluginKey,
        allowSpaces: true,

        items: async ({ query }) => {
          const searchFn = (editor.storage as { wikiLink?: { searchFn: SearchFn | null } })
            .wikiLink?.searchFn
          if (!searchFn) return []
          return searchFn(query)
        },

        command: ({ editor: ed, range, props: item }) => {
          // Delete the '[[' trigger + query text, insert wiki-link mark
          ed.chain()
            .focus()
            .deleteRange(range)
            .insertContent({
              type: 'text',
              marks: [
                {
                  type: 'wikiLink',
                  attrs: {
                    entityId: item.entityId,
                    entityType: item.entityType,
                    label: item.name,
                  },
                },
              ],
              text: item.name,
            })
            .run()
        },

        render: () => {
          let popup: HTMLDivElement | null = null
          let root: Root | null = null
          let menuRef: WikiLinkAutocompleteRef | null = null

          return {
            onStart: (props) => {
              popup = document.createElement('div')
              popup.style.position = 'absolute'
              popup.style.zIndex = '50'
              document.body.appendChild(popup)

              root = createRoot(popup)
              root.render(
                createElement(WikiLinkAutocomplete, {
                  items: props.items as ParaEntityRef[],
                  command: props.command,
                  ref: (instance: WikiLinkAutocompleteRef | null) => {
                    menuRef = instance
                  },
                })
              )

              updatePosition(popup, props.clientRect)
            },

            onUpdate: (props) => {
              if (!root || !popup) return

              root.render(
                createElement(WikiLinkAutocomplete, {
                  items: props.items as ParaEntityRef[],
                  command: props.command,
                  ref: (instance: WikiLinkAutocompleteRef | null) => {
                    menuRef = instance
                  },
                })
              )

              updatePosition(popup, props.clientRect)
            },

            onKeyDown: (props) => {
              if (props.event.key === 'Escape') {
                cleanup()
                return true
              }
              return menuRef?.onKeyDown(props) ?? false
            },

            onExit: () => {
              cleanup()
            },
          }

          function cleanup() {
            if (root) {
              root.unmount()
              root = null
            }
            if (popup) {
              popup.remove()
              popup = null
            }
            menuRef = null
          }

          function updatePosition(
            el: HTMLElement,
            clientRect: (() => DOMRect | null) | null | undefined
          ) {
            if (!clientRect) return
            const rect = clientRect()
            if (!rect) return

            el.style.left = `${rect.left}px`
            el.style.top = `${rect.bottom + 4}px`
          }
        },
      } as SuggestionOptions<ParaEntityRef>),

      // ─── Click Handler Plugin (navigate on click) ─────
      new Plugin({
        key: wikiLinkClickPluginKey,
        props: {
          handleClick(view, _pos, event) {
            const target = event.target as HTMLElement
            if (!target) return false

            // Walk up to find the wiki-link span
            const wikiLinkEl = target.closest('span[data-entity-id]') as HTMLElement | null
            if (!wikiLinkEl) return false

            const entityId = wikiLinkEl.getAttribute('data-entity-id')
            const entityType = wikiLinkEl.getAttribute('data-entity-type')
            if (!entityId || !entityType) return false

            // Dispatch custom event for React to handle navigation
            window.dispatchEvent(
              new CustomEvent('orion:wiki-link-navigate', {
                detail: { entityId, entityType },
              })
            )

            return true
          },
        },
      }),
    ]
  },
})

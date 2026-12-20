/**
 * A2UI Runtime — Component Registry
 *
 * Maps component type names to React renderers.
 * Orion's registry supports mutable state (setState) unlike CCW's read-only registry.
 */
import type { ComponentRendererProps } from './types'

export type ComponentRenderer = React.FC<ComponentRendererProps>

class A2UIRegistry {
  private renderers = new Map<string, ComponentRenderer>()

  /**
   * Register a component renderer for a given type name.
   */
  register(type: string, renderer: ComponentRenderer): void {
    this.renderers.set(type, renderer)
  }

  /**
   * Get the renderer for a component type. Returns undefined if not registered.
   */
  get(type: string): ComponentRenderer | undefined {
    return this.renderers.get(type)
  }

  /**
   * Check if a renderer is registered for the given type.
   */
  has(type: string): boolean {
    return this.renderers.has(type)
  }

  /**
   * List all registered component type names.
   */
  types(): string[] {
    return Array.from(this.renderers.keys())
  }

  /**
   * Clear all registrations (useful for testing).
   */
  clear(): void {
    this.renderers.clear()
  }
}

/** Singleton registry instance */
export const a2uiRegistry = new A2UIRegistry()

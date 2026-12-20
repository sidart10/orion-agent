/**
 * useCommandAutocomplete Hook
 * Epic A5: Slash Commands
 *
 * Provides command autocomplete functionality with fuzzy matching.
 * V4: Adds two-column hierarchical browse mode with category navigation.
 */

import { useState, useMemo, useCallback, useEffect } from 'react';
import fuzzysort from 'fuzzysort';
import { useCommandStore } from '@/stores/commandStore';
import { COMMAND_REGISTRY, AGENT_REGISTRY } from '@/lib/slash-commands/registry';
import type { PaletteCategory } from '@/types/commands';
import type {
  UseCommandAutocompleteResult,
  CommandInfo,
  PaletteBrowseItem,
} from '@/components/chat/CommandAutocomplete/types';
import { useMarketplaceStore } from '@/stores/marketplaceStore';

const EMPTY_COMMANDS: CommandInfo[] = [];

/**
 * Hook for command autocomplete functionality.
 *
 * @param inputValue - Current input value from text field
 * @returns Autocomplete state and actions
 */
export function useCommandAutocomplete(
  inputValue: string,
  hasChipSelected = false,
): UseCommandAutocompleteResult {
  const [selectedIndex, setSelectedIndexState] = useState(0);
  const [manuallyClosed, setManuallyClosed] = useState(false);
  const [lastInput, setLastInput] = useState(inputValue);

  // V4 hierarchy state
  const [activeCategory, setActiveCategoryState] = useState<PaletteCategory>('skills');
  const [activeGroup, setActiveGroupState] = useState<string | null>(null);
  const [focusColumn, setFocusColumn] = useState<'left' | 'right'>('left');
  const [leftIndex, setLeftIndex] = useState(0);

  // A5.7: Load commands from database on mount
  const loadCommands = useCommandStore((state) => state.loadCommands);
  const dbCommands = useCommandStore((state) => state.commands ?? EMPTY_COMMANDS);

  // Marketplace store for installed agent packs (with drill-down detail)
  const installedPacks = useMarketplaceStore((s) => s.plugins);
  const loadPlugins = useMarketplaceStore((s) => s.loadPlugins);
  const selectedPackDetail = useMarketplaceStore((s) => s.selectedDetail);
  const selectPlugin = useMarketplaceStore((s) => s.selectPlugin);
  const detailLoading = useMarketplaceStore((s) => s.detailLoading);

  // Load commands and plugins on mount
  useEffect(() => {
    if (loadCommands) {
      loadCommands();
    }
    if (loadPlugins) {
      loadPlugins();
    }
  }, [loadCommands, loadPlugins]);

  // Process input - trim whitespace
  const trimmedInput = inputValue.trim();

  // Track input changes to reset manual close
  useEffect(() => {
    if (inputValue !== lastInput) {
      setLastInput(inputValue);
      setManuallyClosed(false);
    }
  }, [inputValue, lastInput]);

  // Build list of all available commands
  // V3: COMMAND_REGISTRY is the single source of truth.
  // DB commands are supplementary: user skills upserted on skill-changed
  // (src/lib/ipc/skills.ts) and plugin skills upserted by the
  // plugin-skills-discovered listener in useStreamingSession.
  // registerSkillCommands purges both kinds at app start.
  const allCommands = useMemo<CommandInfo[]>(() => {
    // Start with the canonical registry
    const commands: CommandInfo[] = COMMAND_REGISTRY.filter(
      (def) => def.userInvocable !== false,
    ).map((def) => ({
      name: def.name,
      description: def.description,
      source: def.source as CommandInfo['source'],
    }));
    const seen = new Set<string>(commands.map((c) => c.name));

    // Merge in DB commands (may have updated descriptions from user customization)
    for (const dbCmd of dbCommands) {
      if (seen.has(dbCmd.name)) {
        // DB can override description but registry stays authoritative for existence
        const idx = commands.findIndex((c) => c.name === dbCmd.name);
        if (idx >= 0 && dbCmd.description) {
          commands[idx] = { ...commands[idx], description: dbCmd.description };
        }
      } else {
        // DB-only commands (e.g., user-created custom commands)
        seen.add(dbCmd.name);
        commands.push(dbCmd);
      }
    }

    // Merge skills from the pack
    if (selectedPackDetail?.skills) {
      for (const skill of selectedPackDetail.skills) {
        const skillName = `/${skill.name}`;
        if (!seen.has(skillName)) {
          seen.add(skillName);
          commands.push({
            name: skillName,
            description: '',
            source: 'skill' as CommandInfo['source'],
          });
        }
      }
    }

    return commands;
  }, [dbCommands, selectedPackDetail]);

  // Compute isOpen directly (derived state)
  const isOpen = useMemo(() => {
    if (hasChipSelected) return false;
    if (manuallyClosed) return false;
    return trimmedInput.startsWith('/');
  }, [trimmedInput, manuallyClosed, hasChipSelected]);

  // Extract search query (text after /)
  const searchQuery = useMemo(() => {
    if (!trimmedInput.startsWith('/')) return '';
    return trimmedInput.slice(1); // Remove leading /
  }, [trimmedInput]);

  // V4: Mode derivation
  const mode = useMemo<'browse' | 'filter'>(() => {
    return searchQuery === '' ? 'browse' : 'filter';
  }, [searchQuery]);

  // Filter and sort commands using fuzzy matching
  const items = useMemo<CommandInfo[]>(() => {
    if (!trimmedInput.startsWith('/')) return [];

    // If just "/", return all commands
    if (searchQuery === '') {
      return allCommands;
    }

    const lowerQuery = searchQuery.toLowerCase();

    // Search both name (without /) and description
    const searchTargets = allCommands.map((cmd) => ({
      command: cmd,
      nameWithoutSlash: cmd.name.slice(1), // Remove leading /
    }));

    // First check if there are any substring matches in names
    const substringMatches = allCommands.filter((cmd) =>
      cmd.name.slice(1).toLowerCase().includes(lowerQuery),
    );

    // If we have substring matches, prefer those (stricter matching)
    if (substringMatches.length > 0) {
      // Use fuzzysort to sort the substring matches by quality
      const nameResults = fuzzysort.go(searchQuery, searchTargets, {
        key: 'nameWithoutSlash',
        threshold: -10000,
      });

      const resultMap = new Map<string, { command: CommandInfo; score: number }>();

      // Only include substring matches
      for (const result of nameResults) {
        const cmd = result.obj.command;
        const nameWithoutSlash = cmd.name.slice(1).toLowerCase();
        if (nameWithoutSlash.includes(lowerQuery)) {
          resultMap.set(cmd.name, { command: cmd, score: result.score });
        }
      }

      // Also check description matches
      const descResults = fuzzysort.go(searchQuery, allCommands, {
        key: 'description',
        threshold: -10000,
      });

      for (const result of descResults) {
        const cmd = result.obj;
        const descLower = cmd.description.toLowerCase();
        if (descLower.includes(lowerQuery)) {
          const existing = resultMap.get(cmd.name);
          if (!existing || result.score > existing.score) {
            resultMap.set(cmd.name, { command: cmd, score: result.score });
          }
        }
      }

      return Array.from(resultMap.values())
        .sort((a, b) => b.score - a.score)
        .map((r) => r.command);
    }

    // No substring matches - use full fuzzy matching
    const nameResults = fuzzysort.go(searchQuery, searchTargets, {
      key: 'nameWithoutSlash',
      threshold: -10000,
    });

    const descResults = fuzzysort.go(searchQuery, allCommands, {
      key: 'description',
      threshold: -10000,
    });

    const resultMap = new Map<string, { command: CommandInfo; score: number }>();

    for (const result of nameResults) {
      const cmd = result.obj.command;
      resultMap.set(cmd.name, { command: cmd, score: result.score });
    }

    for (const result of descResults) {
      const cmd = result.obj;
      const existing = resultMap.get(cmd.name);
      if (!existing || result.score > existing.score) {
        resultMap.set(cmd.name, { command: cmd, score: result.score });
      }
    }

    return Array.from(resultMap.values())
      .sort((a, b) => b.score - a.score)
      .map((r) => r.command);
  }, [trimmedInput, searchQuery, allCommands]);

  // Reset selected index when items change
  useEffect(() => {
    setSelectedIndexState(0);
  }, [items.length, searchQuery]);

  // V4: Browse items computation
  const browseItems = useMemo<PaletteBrowseItem[]>(() => {
    if (mode !== 'browse') return [];

    if (activeCategory === 'agents') {
      return AGENT_REGISTRY.map((agent) => ({
        type: 'agent' as const,
        id: agent.slug,
        label: agent.name,
        description: agent.description,
        agentSlug: agent.slug,
      }));
    }

    if (activeCategory === 'plugins') {
      // Drilled into a pack — show its commands/skills/agents
      if (activeGroup !== null && selectedPackDetail) {
        const items: PaletteBrowseItem[] = [];
        for (const skill of selectedPackDetail.skills ?? []) {
          items.push({
            type: 'command' as const,
            id: `skill-${skill.name}`,
            label: skill.name,
            description: '',
            command: {
              name: `/${skill.name}`,
              description: '',
              source: 'skill' as CommandInfo['source'],
            },
          });
        }
        for (const agent of selectedPackDetail.agents ?? []) {
          items.push({
            type: 'agent' as const,
            id: `agent-${agent.name}`,
            label: agent.name,
            description: '',
            agentSlug: agent.name,
          });
        }
        return items;
      }
      // Drilled in but detail still loading — return empty (right column waits)
      if (activeGroup !== null) return [];
      // Not drilled in — browseItems is the pack list (used in two-column mode)
      // In three-column mode, the middle column reads pluginPacks separately
      return (installedPacks ?? [])
        .filter((pack) => pack.enabled)
        .map((pack) => {
          const parts: string[] = [];
          if (pack.skillCount > 0)
            parts.push(`${pack.skillCount} Skill${pack.skillCount !== 1 ? 's' : ''}`);
          if (pack.agentCount > 0)
            parts.push(`${pack.agentCount} Agent${pack.agentCount !== 1 ? 's' : ''}`);
          return {
            type: 'plugin' as const,
            id: pack.name,
            label: pack.name,
            description: parts.join(' · ') || pack.description,
          };
        });
    }

    if (activeCategory === 'commands') {
      // Commands category — registry entries with source 'command' (the
      // generator scans prompts/commands/, which does not exist today)
      return COMMAND_REGISTRY.filter(
        (entry) => entry.source === 'command' && entry.userInvocable !== false,
      ).map((cmd) => ({
        type: 'command' as const,
        id: cmd.name,
        label: cmd.name,
        description: cmd.description,
        command: {
          name: cmd.name,
          description: cmd.description,
          source: cmd.source as CommandInfo['source'],
        },
      }));
    }

    // Skills category — builtin + skill entries (excludes commands)
    return COMMAND_REGISTRY.filter(
      (entry) => entry.source !== 'command' && entry.userInvocable !== false,
    ).map((skill) => ({
      type: 'command' as const,
      id: skill.name,
      label: skill.name,
      description: skill.description,
      command: {
        name: skill.name,
        description: skill.description,
        source: skill.source as CommandInfo['source'],
      },
    }));
  }, [mode, activeCategory, activeGroup, installedPacks, selectedPackDetail]);

  // V4: Plugin pack list (always available for three-column layout)
  const pluginPacks = useMemo<PaletteBrowseItem[]>(() => {
    return (installedPacks ?? [])
      .filter((pack) => pack.enabled)
      .map((pack) => {
        const parts: string[] = [];
        if (pack.skillCount > 0)
          parts.push(`${pack.skillCount} Skill${pack.skillCount !== 1 ? 's' : ''}`);
        if (pack.agentCount > 0)
          parts.push(`${pack.agentCount} Agent${pack.agentCount !== 1 ? 's' : ''}`);
        return {
          type: 'plugin' as const,
          id: pack.name,
          label: pack.name,
          description: parts.join(' · ') || pack.description,
        };
      });
  }, [installedPacks]);

  // V4: Counts — derived from registry data
  const agentCount = 0; // Hidden from palette — AGENT_REGISTRY kept for future use
  const skillCount = useMemo(() => {
    return (
      COMMAND_REGISTRY.filter((e) => e.source === 'skill' && e.userInvocable !== false).length +
      COMMAND_REGISTRY.filter((e) => e.source === 'builtin').length
    );
  }, []);
  const commandCount = useMemo(() => {
    return COMMAND_REGISTRY.filter((e) => e.source === 'command' && e.userInvocable !== false)
      .length;
  }, []);
  const pluginCount = (installedPacks ?? []).filter((p) => p.enabled).length;

  // Dynamic category order — only categories with items appear
  const categoryOrder = useMemo<PaletteCategory[]>(() => {
    const cats: PaletteCategory[] = [];
    if (skillCount > 0) cats.push('skills');
    if (commandCount > 0) cats.push('commands');
    if (pluginCount > 0) cats.push('plugins');
    return cats.length > 0 ? cats : ['skills']; // fallback: always show skills
  }, [skillCount, commandCount, pluginCount]);

  // V4: Reset browse state when switching from filter to browse
  useEffect(() => {
    if (mode === 'browse') {
      setFocusColumn('left');
      setSelectedIndexState(0);
      setActiveGroupState(null);
    }
  }, [mode]);

  // =========================================================================
  // Navigation functions
  // =========================================================================

  const navigateDown = useCallback(() => {
    if (mode === 'filter') {
      if (items.length === 0) return;
      setSelectedIndexState((prev) => (prev + 1) % items.length);
      return;
    }
    // Browse mode
    if (focusColumn === 'left') {
      const nextIdx = Math.min(leftIndex + 1, categoryOrder.length - 1);
      setLeftIndex(nextIdx);
      setActiveCategoryState(categoryOrder[nextIdx]);
      setActiveGroupState(null);
      setSelectedIndexState(0);
      return;
    }
    if (browseItems.length === 0) return;
    setSelectedIndexState((prev) => (prev + 1) % browseItems.length);
  }, [mode, items.length, focusColumn, browseItems.length, leftIndex]);

  const navigateUp = useCallback(() => {
    if (mode === 'filter') {
      if (items.length === 0) return;
      setSelectedIndexState((prev) => (prev - 1 + items.length) % items.length);
      return;
    }
    // Browse mode
    if (focusColumn === 'left') {
      const nextIdx = Math.max(leftIndex - 1, 0);
      setLeftIndex(nextIdx);
      setActiveCategoryState(categoryOrder[nextIdx]);
      setActiveGroupState(null);
      setSelectedIndexState(0);
      return;
    }
    if (browseItems.length === 0) return;
    setSelectedIndexState((prev) => (prev - 1 + browseItems.length) % browseItems.length);
  }, [mode, items.length, focusColumn, browseItems.length, leftIndex]);

  const setSelectedIndex = useCallback(
    (index: number) => {
      const listLength = mode === 'browse' ? browseItems.length : items.length;
      if (listLength === 0) {
        setSelectedIndexState(0);
        return;
      }
      // Clamp to valid range
      const clamped = Math.max(0, Math.min(index, listLength - 1));
      setSelectedIndexState(clamped);
    },
    [mode, browseItems.length, items.length],
  );

  // V4: Category and group navigation
  const setActiveCategory = useCallback(
    (cat: PaletteCategory) => {
      setActiveCategoryState(cat);
      setLeftIndex(categoryOrder.indexOf(cat));
      setFocusColumn('right');
      setSelectedIndexState(0);
      // Auto-select first pack when switching to plugins (three-column immediately)
      if (cat === 'plugins') {
        const firstPack = (installedPacks ?? []).find((p) => p.enabled);
        if (firstPack) {
          setActiveGroupState(firstPack.name);
          selectPlugin(firstPack.name);
        } else {
          setActiveGroupState(null);
        }
      } else {
        setActiveGroupState(null);
      }
    },
    [installedPacks, selectPlugin],
  );

  const setActiveGroup = useCallback(
    (group: string | null) => {
      setActiveGroupState(group);
      setSelectedIndexState(0);
      // When drilling into a plugin pack, load its detail
      if (group !== null && activeCategory === 'plugins') {
        selectPlugin(group);
      }
    },
    [activeCategory, selectPlugin],
  );

  const navigateRight = useCallback(() => {
    if (focusColumn === 'left') {
      setFocusColumn('right');
      setSelectedIndexState(0);
      // Auto-select first pack when entering plugins via keyboard
      if (activeCategory === 'plugins' && activeGroup === null) {
        const firstPack = (installedPacks ?? []).find((p) => p.enabled);
        if (firstPack) {
          setActiveGroupState(firstPack.name);
          selectPlugin(firstPack.name);
        }
      }
      return;
    }
    // In right column — drill into plugin pack if applicable
    if (activeCategory === 'plugins' && activeGroup === null) {
      const item = browseItems[selectedIndex];
      if (item?.type === 'plugin') {
        setActiveGroupState(item.id);
        setSelectedIndexState(0);
        selectPlugin(item.id);
      }
    }
  }, [
    focusColumn,
    activeCategory,
    activeGroup,
    browseItems,
    selectedIndex,
    selectPlugin,
    installedPacks,
  ]);

  const navigateBack = useCallback(() => {
    // Back from drilled plugin pack to pack list
    if (activeCategory === 'plugins' && activeGroup !== null) {
      setActiveGroupState(null);
      setSelectedIndexState(0);
      return;
    }
    if (focusColumn === 'right') {
      setFocusColumn('left');
      return;
    }
    // Already at leftmost — no-op (caller can close palette)
  }, [focusColumn, activeCategory, activeGroup]);

  // V4: getBreadcrumb
  const getBreadcrumb = useCallback((command: CommandInfo): string => {
    const entry = COMMAND_REGISTRY.find((e) => e.name === command.name);
    if (!entry) return '';
    if (entry.source === 'command') return 'Commands';
    return 'Skills';
  }, []);

  // =========================================================================
  // Selection function (V4-aware)
  // =========================================================================

  const selectCurrent = useCallback((): string | null => {
    if (mode === 'filter') {
      // V3 behavior preserved
      if (items.length === 0) {
        setManuallyClosed(true);
        return null;
      }
      const selected = items[selectedIndex];
      setManuallyClosed(true);
      return selected?.name ?? null;
    }

    // Browse mode
    if (focusColumn === 'left') {
      // Enter the category
      setFocusColumn('right');
      setSelectedIndexState(0);
      return null;
    }

    const item = browseItems[selectedIndex];
    if (!item) return null;

    if (item.type === 'command' && item.command) {
      // Select the skill
      setManuallyClosed(true);
      return item.command.name;
    }

    // Agent/plugin — no-op for now
    return null;
  }, [mode, items, selectedIndex, focusColumn, browseItems]);

  // Close function
  const close = useCallback(() => {
    setManuallyClosed(true);
    setSelectedIndexState(0);
  }, []);

  return {
    // V3 fields (unchanged)
    isOpen,
    items,
    selectedIndex,
    setSelectedIndex,
    navigateUp,
    navigateDown,
    selectCurrent,
    close,

    // V4 additions
    mode,
    activeCategory,
    activeGroup,
    focusColumn,
    leftIndex,
    browseItems,
    navigateRight,
    navigateBack,
    setActiveCategory,
    setActiveGroup,
    getBreadcrumb,
    agentCount,
    skillCount,
    commandCount,
    pluginCount,
    pluginPacks,
    detailLoading: detailLoading ?? false,
  };
}

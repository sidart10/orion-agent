/**
 * Todo Store
 * Tracks latest TodoWrite snapshot per conversation for sidebar display.
 *
 * Design decisions:
 * - Stores only the LATEST todo snapshot (TodoWrite replaces, not appends)
 * - Scoped to active conversation via conversationId
 * - Clear on session switch
 */

import { create } from 'zustand';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  content: string;
  status: TodoStatus;
  activeForm?: string;
}

interface TodoStore {
  /** Current todo items (latest TodoWrite snapshot) */
  items: TodoItem[];
  /** Conversation ID this todo list belongs to */
  conversationId: string | null;

  /** Update todo items from a TodoWrite tool call */
  setItems: (conversationId: string, items: TodoItem[]) => void;
  /** Clear todos (on session switch) */
  clear: () => void;
  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

export const useTodoStore = create<TodoStore>((set) => ({
  items: [],
  conversationId: null,

  setItems: (conversationId, items) => set({ conversationId, items }),
  clear: () =>
    set((state) =>
      state.items.length === 0 && state.conversationId === null
        ? state
        : { items: [], conversationId: null },
    ),
  reset: () => set({ items: [], conversationId: null }),
}));

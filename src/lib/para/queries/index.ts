/**
 * PARA Query Functions — Barrel Index
 *
 * Re-exports all query functions and types from sub-modules.
 * Consumers import from '@/lib/para/queries' which resolves to this index.
 */

// Re-export schema types for query consumers
export type { ParaProject, ParaArea, ParaContact, ParaInboxItem, ParaTask } from '@/db/schema';

// Sub-module re-exports
export * from './projects';
export * from './areas';
export * from './resources';
export * from './inbox';
export * from './contacts';
export * from './relations';
export * from './mutations';
export * from './aggregates';
export * from './tasks';
export * from './updateProject';
export * from './home-stats';

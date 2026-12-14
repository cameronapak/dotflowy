---
name: db-core
description: >
  TanStack DB core concepts: createCollection with queryCollectionOptions,
  electricCollectionOptions, powerSyncCollectionOptions, rxdbCollectionOptions,
  trailbaseCollectionOptions, localOnlyCollectionOptions. Live queries via
  query builder (from, where, join, select, groupBy, orderBy, limit). Optimistic
  mutations with draft proxy (collection.insert, collection.update,
  collection.delete). createOptimisticAction, createTransaction,
  createPacedMutations. Includes a React hooks reference for useLiveQuery.
type: core
library: db
library_version: '0.6.0'
---

# TanStack DB — Core Concepts

TanStack DB is a reactive client-side data store. It loads data into typed
collections from any backend (REST APIs, sync engines, local storage), provides
sub-millisecond live queries via differential dataflow, and supports instant
optimistic mutations with automatic rollback.

Framework packages (`@tanstack/react-db`, `@tanstack/vue-db`, `@tanstack/svelte-db`,
`@tanstack/solid-db`) re-export everything from `@tanstack/db` plus framework-specific
hooks. In framework projects, import from the framework package directly.
`@tanstack/angular-db` is the exception -- import operators from `@tanstack/db` separately.

## Sub-Skills

| Need to...                                       | Read                                                 |
| ------------------------------------------------ | ---------------------------------------------------- |
| Create a collection, pick an adapter, add schema | [Setup](./collection-setup/SKILL.md)                 |
| Query data with where, join, groupBy, select     | [Live queries](./live-queries/SKILL.md)              |
| Insert, update, delete with optimistic UI        | [Mutations](./mutations-optimistic/SKILL.md)         |
| Build a custom sync adapter                      | [Custom adapter](./custom-adapter/SKILL.md)          |
| Persist collections to SQLite (offline cache)    | [Persistence](./persistence/SKILL.md)                |
| Use React query hooks                            | [React bindings](./references/react-db.md)           |
| Diagnose interrupted outline saves              | [Dotflowy durability](../durability/SKILL.md)        |

For outline rendering, follow `src/data/tree-store.ts`. Its per-node subscriptions avoid rebuilding the entire tree index on each keystroke.

## Version

These examples target @tanstack/db v0.6.0. Check the installed package's types before using them.

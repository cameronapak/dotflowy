---
name: effect
description: |
  Opinionated guide for building production TypeScript applications with Effect v4. Use when implementing Effect workflows, services, layers, schemas, configuration, schedules, caches, streams, HTTP clients, or tests.
license: MIT
compatibility: Requires Effect v4. Examples are reviewed against the version documented in this repository.
---

# Effect

Use current Effect v4 APIs and the production defaults in this skill. Established project conventions still take precedence unless the task is explicitly changing them.

## Source Rule

- From the repo root, `root=$(bun run effect:src)` locates the installed release. Read `$root/AGENTS.md` and follow the relevant example into `$root/ai-docs/src/`. Check signatures and stability in `$root/src/` and public paths in `$root/package.json`. These read-only references take precedence over recipes here or upstream main. Import through public package exports only.
- Look for an Effect module before adding a dependency or writing custom async machinery. Use public `@stability unstable` APIs when they fit. Keep version-sensitive calls at the owning boundary and test its behavior. For example, the socket producer uses `effect/socket`; stability labels do not imply an `effect/unstable/` import path.

## Branch Chooser

Read only the branch references that match the task.

- [Schemas](./references/SCHEMA.md): data models, brands, variants, optional keys, decoders.
- [Services and layers](./references/SERVICES_LAYERS.md): module surfaces, runtime wiring, errors, `Effect.fn`, test services.
- [Configuration](./references/CONFIG.md): environment variables, `ConfigProvider`, `layerConfig`.
- [Scheduling](./references/SCHEDULING.md): retry, repeat, polling, backoff, jitter, rate limits, pass loops.
- [Caching](./references/CACHING.md): memoization, per-key TTL, deduplication, request batching.
- [Streams](./references/STREAMS.md): event sources, async iterables, queues, pub/sub, pagination, backpressure.
- [HTTP clients](./references/HTTP_CLIENTS.md): outgoing calls, status handling, rate limiting.
- [Testing](./references/TESTING.md): time, sleeps, concurrency synchronization, fakes.

If a task spans several branches, read all matching files before editing.

## Dotflowy conventions

Use the installed Effect version and Effect Schema on both sides of the wire. Follow [focused Effect feedback](../../../CONTRIBUTING.md#focused-effect-feedback) before and after editing Effect code. Advisory findings need investigation; `bun run check:effect` remains the errors-only gate.

Bridge Effect where another runtime owns the contract. TanStack mutation handlers must throw on failure to trigger optimistic rollback. React handlers run or fork the program at the event boundary. Keep Durable Object writes in native synchronous SQLite transactions: an Effect transaction cannot roll back storage.

- Keep pure planners pure. When one effect needs an earlier result, name each `yield*` result in `Effect.gen`. Keep short independent transformations in a pipe.
- Tag failures by the recovery decision. In `src/data/nodes-client-effect.ts`, a transport failure, a received refusal and an expired deadline require different handling. Preserve existing `Data.TaggedError` families. Use schema-backed errors where encoding or decoding matters. Branch on tags and typed fields, never message wording.
- Use `Option` for internal lookups where absence is expected. Preserve meaningful wire distinctions: a node's `parentId: null` means top level. Do not collapse an omitted patch field into an explicit clear.
- Represent mutually exclusive phases with tagged variants. Handle every variant explicitly using the local exhaustive matcher or switch. In `src/data/sync-supervision.ts`, only `Reestablish` carries a delay; `Stop` and `GiveUp` have different user-visible consequences.

Adapted from [Ratstack's Effect style](https://ratstack.sh/skills/effect-style).

## Core Defaults

- Compose workflows with `Effect.gen(function* () { ... })`.
- Define public service methods and non-trivial internal service methods with `Effect.fn("Domain.operation")`.
- Use `Effect.fnUntraced` only for internal helpers where stack-frame/span metadata is intentionally unnecessary.
- Prefer `Context.Service` for application services when the codebase has not standardized on another current service-tag style.
- Build real service implementations with `Layer.effect(Service, Effect.gen(...))` and return `Service.of({ ... })`.
- Model records with `Schema.Struct(...)` plus a same-name `interface`.
- Model schema-backed errors with `Schema.TaggedError`.
- Read runtime config through `Config`, not direct `process.env` access in application logic.
- Use `Schedule` for retry, repeat, polling, pacing, and backoff policies.
- Use `Stream` for effectful sources that emit many values over time and need pull, backpressure, interruption, or transformation.
- Prefer Effect HTTP client modules for outgoing HTTP in Effect applications when their typed errors, layers, and client transforms are useful.
- Prefer Effect-aware tests, explicit layers, and deterministic synchronization over sleeps.
- Prefer decoders and `schema.makeEffect(...)` at untrusted boundaries; reserve throwing `schema.make(...)` for trusted construction, and never use casts to skip validation.

## Quick Selection Guide

- Ordinary object record: `Schema.Struct(...)` plus same-name `interface`.
- Scalar ID/value object: constrained branded schema.
- Internal workflow decision or state: `Data.TaggedEnum<...>` plus `Data.taggedEnum<...>()` constructors and exhaustive `$match`.
- Reusable boundary-crossing tagged variant: `Schema.TaggedStruct(...)` plus same-name `interface`.
- Boundary-crossing tagged union: `Schema.TaggedUnion(...)` with `.cases`, `.guards`, and `.match`.
- External/custom discriminator such as `type`: `Schema.Struct({ type: Schema.tag("variant"), ... })` plus `Schema.toTaggedUnion("type")` when union helpers are needed.
- Unknown boundary payload: `Schema.decodeUnknownEffect(...)`.
- Service boundary: `Context.Service<Service, Interface>()(...)` plus `Layer.effect(...)` plus `Service.of(...)`.
- Public or non-trivial internal service method: `Effect.fn("Domain.operation")`.
- Runtime configuration: `Config` recipes read in layers; override with `ConfigProvider` in tests.
- Event source: `Stream` consumed with `Stream.runForEach(...)` and forked with `Effect.forkScoped` in the owning layer.
- Queue-backed event source: `Queue` for the producer boundary, `Stream.fromQueue(...)` for consumers.
- Broadcast event source: `PubSub` / `Stream.fromPubSub(...)` or `SubscriptionRef` for latest-value state.
- Polling worker: `runPass().pipe(Effect.repeat(Schedule.spaced(...)))`, with typed pass failures handled before repeat.
- Retry transient operation: `Effect.retry(...)` / `Effect.retryOrElse(...)` with a bounded `Schedule`.
- Keyed lookup cache with TTL and concurrent-lookup dedupe: prefer `Cache.make(...)` / exit-aware `Cache.makeWith(...)` when their lifecycle and eviction model fit.
- Memoize a single effect result: `Effect.cached(...)` / `Effect.cachedWithTTL(...)`.
- Batch N keys into one backend call (only when a real batch endpoint exists): `Effect.request(...)` + `RequestResolver`.
- HTTP request in an Effect application: prefer Effect `HttpClient` plus request/response schema decoding.
- HTTP transient retry: `HttpClient.retryTransient(...)`.
- Time-sensitive test: `TestClock`, not real sleeping.
- Concurrent/background test synchronization: `Deferred`, `Queue`, `Latch`, `Ref`, or explicit test hooks.

## Boundary Rules

- Keep HTTP handlers thin: decode input, read context, call services, map typed errors to transport responses.
- Keep business rules in services or domain functions, not transport handlers.
- Wrap HTTP clients, SDKs, CLIs, and external integrations in named effects at adapter boundaries.
- Decode persisted rows with Schema or SQL-specific helpers when values are not trivially trusted.
- Keep provider/network calls outside authoritative database transactions.
- Catch or retry only when the current boundary has a truthful response.
- Retry only when the operation has proven idempotency.
- Let exhausted failures remain visible unless the boundary has a real fallback.

## Do Nots

- Do not use `as any`, non-null assertions, or unchecked casts to silence Effect typing problems.
- Do not introduce `Schema.Class` or `Schema.TaggedClass` as default app data-modeling patterns.
- Do not hand-roll `_tag` error classes when `Data.TaggedError` or `Schema.TaggedError` fits.
- Do not use cause-level recovery when typed-error recovery is enough.
- Do not use `Layer.mergeAll(...)` or `provideMerge(...)` as blind make-it-compile tools.
- Do not hide required application authority, credentials, persistence, transports, or external services behind `Context.Reference` defaults.
- Do not add arbitrary `Effect.sleep(...)` to tests when a deterministic synchronization primitive is available.
- Do not hand-roll Map/TTL/prune caches or in-flight dedupe when `effect/Cache` fits.

import { Duration, Effect, Schedule, type Scope } from "effect";

/** Retry only the fetch, never status handling or an acknowledgement read. */
export const transportRetries = Schedule.max([
  Schedule.exponential("100 millis"),
  Schedule.recurs(4),
]);

/** Keep Effect.abortSignal alive through retries and response consumption.
 * A fetch resolves at headers, before the body has necessarily arrived. */
export function withRequestBudget<A, E, Timeout>(
  request: Effect.Effect<A, E, Scope.Scope>,
  timeoutError: () => Timeout,
): Effect.Effect<A, E | Timeout> {
  return request.pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: Duration.seconds(8),
      orElse: () => Effect.fail(timeoutError()),
    }),
  );
}

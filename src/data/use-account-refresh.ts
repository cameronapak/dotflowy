import { Effect } from "effect";
import { useCallback, useEffect, useEffectEvent, useState } from "react";

export function useAccountRefresh<A, E>(
  load: Effect.Effect<A, E>,
  apply: (result: A | null) => void,
) {
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const commit = useEffectEvent(apply);

  // React interrupts the previous run on refresh or unmount. Interruption
  // bypasses match, so only a completed check can update the provider.
  useEffect(() => {
    return Effect.runCallback(
      load.pipe(
        Effect.timeout("8 seconds"),
        Effect.match({ onSuccess: commit, onFailure: () => commit(null) }),
      ),
    );
  }, [load, revision]);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  return reload;
}

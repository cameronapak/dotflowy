import { Effect, Schema } from "effect";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { subscription } from "../lib/auth-client";
import { MembershipSchema, type Membership } from "./membership-schema";
import { useAccountRefresh } from "./use-account-refresh";

const loadMembership = Effect.tryPromise(async (signal) => {
  const response = await fetch("/api/membership", {
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Membership unavailable");
  return response.json();
}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(MembershipSchema)));

export const checkoutError = "Couldn’t open checkout. Try again.";

export async function startCheckout(
  plan: "unlimited" | "founding",
  annual: boolean,
) {
  const { error } = await subscription.upgrade({
    plan,
    annual,
    successUrl: "/settings?checkout=success",
    cancelUrl: "/settings?checkout=canceled",
  });
  if (error) throw new Error(error.message ?? checkoutError);
}

const initial = {
  state: "loading" as const,
  plan: null,
  subs: [],
  legacyLeaf: false,
  welcome: null,
};
type Snapshot = Omit<Membership, "plan"> & {
  state: "loading" | "error" | "ready";
  plan: Membership["plan"] | null;
};
let snapshot: Snapshot = initial;
const Context = createContext<Snapshot & { reload: () => void }>({
  ...initial,
  reload: () => {},
});

// Event-time access for the theme action, which is shared by Settings and ⌘K.
export const peekMembership = () => snapshot;

export function MembershipProvider({ children }: { children: ReactNode }) {
  const [membership, setMembership] = useState<Snapshot>(initial);
  const reload = useAccountRefresh(loadMembership, (data) => {
    snapshot = data
      ? { ...data, state: "ready" }
      : { ...initial, state: "error" };
    setMembership(snapshot);
  });
  useEffect(() => {
    const trialEnd = membership.subs.find(
      (sub) => sub.status === "trialing",
    )?.trialEnd;
    const ends = [
      trialEnd ? new Date(trialEnd).getTime() : null,
      membership.giftEndsAt,
    ].filter(
      (end): end is number => typeof end === "number" && end > Date.now(),
    );
    if (!ends.length) return;
    const remaining = Math.min(...ends) - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(reload, Math.min(remaining + 1000, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [membership.subs, membership.giftEndsAt, reload]);
  return (
    <Context.Provider value={{ ...membership, reload }}>
      {children}
    </Context.Provider>
  );
}

export const useMembership = () => useContext(Context);

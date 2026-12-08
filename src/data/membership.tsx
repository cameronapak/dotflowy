import { Schema } from "effect";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { subscription } from "../lib/auth-client";
import { MembershipSchema, type Membership } from "./membership-schema";
import { permissionsFor, type Can } from "./permissions";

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
  if (error)
    throw new Error(
      error.message ?? "Couldn't start checkout. Please try again.",
    );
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

/** The client's copy of the permission table (ADR 0100), built from the
 *  server's membership answer. A display hint only: the Worker enforces. Null
 *  until membership is ready, so nothing is locked or offered while loading.
 *  Admin hints come from AdminAccessProvider, so admin is false here. */
export const membershipPermissions = (
  membership: Pick<Snapshot, "state" | "plan" | "legacyLeaf">,
): Can | null =>
  membership.state === "ready" && membership.plan !== null
    ? permissionsFor({
        plan: membership.plan,
        admin: false,
        scope: "session",
        legacyLeaf: membership.legacyLeaf,
      })
    : null;

export function MembershipProvider({ children }: { children: ReactNode }) {
  const [membership, setMembership] = useState<Snapshot>(initial);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    fetch("/api/membership", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Membership unavailable");
        return Schema.decodeUnknownSync(MembershipSchema)(
          await response.json(),
        );
      })
      .then((data) => {
        if (active) {
          snapshot = { ...data, state: "ready" };
          setMembership(snapshot);
        }
      })
      .catch(() => {
        if (active) {
          snapshot = { ...initial, state: "error" };
          setMembership(snapshot);
        }
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [revision]);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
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

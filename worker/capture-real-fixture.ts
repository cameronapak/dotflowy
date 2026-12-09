// The fixture routes in capture-real-worker.ts accept this body. It lives on
// its own so capture-real.test.ts can import it without typechecking the
// whole Worker graph.
export type FixtureInput = {
  userId: string;
  password?: string;
  name?: string;
  expiry?: "30d" | "90d";
  permission?: "capture" | "read" | "write";
  expiresAt?: number | null;
  attemptId?: string;
  date?: string;
  text?: string;
  cachedTitle?: string;
  refresh?: boolean;
  fingerprint?: string;
  limit?: number | null;
  nodeId?: string;
  updatedText?: string;
  kind?: "embed";
  expected?: string;
  id?: string;
  sessionCreatedAt?: number;
  authorization?: string;
  now?: number;
  manageMethod?: "GET" | "POST" | "DELETE";
  manageBody?: unknown;
  origin?: string;
};

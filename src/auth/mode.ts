export type AuthMode = "local" | "hosted";

/** Kept free of web imports, so that the worker can ask too. */
export function getAuthMode(): AuthMode {
  return process.env.AUTH_MODE === "hosted" ? "hosted" : "local";
}

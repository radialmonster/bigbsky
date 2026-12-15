// Only decode the app state returned by the OAuth SDK after token exchange.
export function subscriptionUri(state: string | null | undefined): string | undefined {
  if (!state?.startsWith("{")) return;
  try {
    const { subscribe, started } = JSON.parse(state);
    const age = Date.now() - started;
    if (typeof started !== "number" || age < 0 || age > 30 * 60_000) return;
    if (typeof subscribe === "string" &&
        /^at:\/\/did:[a-z]+:[A-Za-z0-9._:%-]+\/app\.bsky\.feed\.generator\/(?!\.{1,2}$)[A-Za-z0-9._~:-]{1,512}$/.test(subscribe)) {
      return subscribe;
    }
  } catch {
    return;
  }
}

export function signInOptions(subscribe?: string, create = false) {
  const id = crypto.randomUUID();
  if (!subscribe) return { state: id };
  const state = JSON.stringify({ id, subscribe, started: Date.now() });
  if (!subscriptionUri(state)) throw new Error("This feed link is invalid.");
  return { state, ...(create ? { prompt: "create" as const } : {}) };
}

import { AsyncLocalStorage } from "node:async_hooks";

/** The address of the computer whose request is being handled, for telling users' jobs apart. */
export const requestClient = new AsyncLocalStorage<string>();

export function currentClient(): string {
  return requestClient.getStore() ?? "local";
}

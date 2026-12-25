import { AsyncLocalStorage } from "node:async_hooks";

/** The address of the computer whose request is being handled, for telling users' jobs apart. */
export const requestClient = new AsyncLocalStorage<string>();

export function currentClient(): string {
  return requestClient.getStore() ?? "local";
}

/** The person whose token a request carries; unset for the main token from .env. */
export const requestUser = new AsyncLocalStorage<string | undefined>();

export function currentUser(): string | undefined {
  return requestUser.getStore();
}

/** How a request came in: an MCP client, the web page, or another program using the web address directly. */
export type Source = "mcp" | "web" | "script";

export const requestSource = new AsyncLocalStorage<Source>();

export function currentSource(): Source | undefined {
  return requestSource.getStore();
}

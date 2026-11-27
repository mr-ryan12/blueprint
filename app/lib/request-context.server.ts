import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type { Database } from "./db.server";
import type { AppSettings } from "./env.server";

export const requestIdHeader = "x-request-id";

type ErrorPhase = "adapter" | "router" | "render";

export interface RequestContext {
  readonly requestId: string;
  readonly logger: Logger;
  readonly settings: AppSettings;
  readonly requiresSafeErrorResponse: boolean;
  reportUnexpectedError(error: unknown, phase: ErrorPhase): void;
}

declare module "react-router" {
  interface AppLoadContext {
    database: Database;
    checkDatabaseReady(): Promise<boolean>;
    requestContext: RequestContext;
  }
}

export function createRequestContext(
  incomingId: string | string[] | undefined,
  rootLogger: Logger,
  settings: AppSettings,
): RequestContext {
  const requestId =
    typeof incomingId === "string" &&
    /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(incomingId)
      ? incomingId
      : randomUUID();
  const logger = rootLogger.child({ requestId });
  const reported = new Set<unknown>();
  let requiresSafeErrorResponse = false;

  return {
    requestId,
    logger,
    settings,
    get requiresSafeErrorResponse() {
      return requiresSafeErrorResponse;
    },
    reportUnexpectedError(error, phase) {
      if (phase === "router" && !(error instanceof Error)) {
        requiresSafeErrorResponse = true;
      }
      if (reported.has(error)) {
        return;
      }
      reported.add(error);
      // Error objects can carry customer data, credentials and raw transport state.
      logger.error(
        { event: "request.error", phase },
        "Unexpected request error",
      );
    },
  };
}

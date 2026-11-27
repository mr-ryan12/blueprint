import { Axios, isAxiosError } from "axios";
import { requestIdHeader, type RequestContext } from "./request-context.server";

type FailureKind = "destination" | "http" | "network" | "timeout";

export class HttpRequestError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly status?: number,
  ) {
    super(`Outbound request failed (${kind}).`);
    this.name = "HttpRequestError";
  }
}

interface HttpClientConfig {
  // Origin and endpoints come from server-owned configuration.
  origin: string;
  endpoints: Readonly<Record<string, string>>;
  timeoutMs?: number;
}

export function createHttpClient({
  origin,
  endpoints,
  timeoutMs = 5_000,
}: HttpClientConfig) {
  const base = URL.parse(origin);
  if (base === null || !/^https?:\/\/[^/\\?#@\s]+\/?$/.test(origin)) {
    throw new Error("Outbound HTTP requires a configured HTTP(S) origin.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new Error("Outbound HTTP timeout must be between 1 and 60000 ms.");
  }

  const destinations = new Map<string, string>();
  for (const [name, path] of Object.entries(endpoints)) {
    const target = URL.parse(path, base);
    if (
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("\\") ||
      target === null ||
      target.origin !== base.origin ||
      target.hash !== ""
    ) {
      throw new Error(
        "Outbound HTTP endpoints must be paths on their configured origin.",
      );
    }
    destinations.set(name, target.href);
  }

  // Instantiate with local defaults so package-wide Axios settings cannot add
  // credentials, routing overrides or interceptors.
  const axiosClient = new Axios({
    adapter: "http",
    proxy: false,
    maxRedirects: 0,
    timeout: timeoutMs,
    maxContentLength: 1024 * 1024,
    responseType: "text",
    validateStatus: (status) => status >= 200 && status < 300,
  });

  return {
    async get(
      endpoint: string,
      context: Pick<RequestContext, "logger" | "requestId">,
      credentials: { authorization?: string } = {},
    ): Promise<string> {
      const destination = destinations.get(endpoint);
      if (destination === undefined) {
        throw new HttpRequestError("destination");
      }

      const { logger, requestId } = context;
      const signal = AbortSignal.timeout(timeoutMs);
      logger.debug({ event: "outbound.request", endpoint, method: "GET" });
      try {
        const response = await axiosClient.get<string>(destination, {
          signal,
          headers: {
            [requestIdHeader]: requestId,
            Authorization: credentials.authorization,
          },
        });
        logger.debug({
          event: "outbound.response",
          endpoint,
          statusCode: response.status,
        });
        return response.data;
      } catch (error) {
        let failure: HttpRequestError;
        if (isAxiosError(error) && error.response) {
          failure = new HttpRequestError("http", error.response.status);
        } else if (
          signal.aborted ||
          (isAxiosError(error) &&
            (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT"))
        ) {
          failure = new HttpRequestError("timeout");
        } else {
          failure = new HttpRequestError("network");
        }

        logger.debug({
          event: "outbound.failure",
          endpoint,
          kind: failure.kind,
          statusCode: failure.status,
        });
        throw failure;
      }
    },
  };
}

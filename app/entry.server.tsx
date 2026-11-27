// Adapted from the MIT-licensed React Router 7.18.5 Node default entry:
// https://github.com/remix-run/react-router/blob/react-router%407.18.5/packages/react-router-dev/config/defaults/entry.server.node.tsx
import { PassThrough } from "node:stream";
import { createReadableStreamFromReadable } from "@react-router/node";
import { isbot } from "isbot";
import {
  renderToPipeableStream,
  type RenderToPipeableStreamOptions,
} from "react-dom/server";
import {
  isRouteErrorResponse,
  ServerRouter,
  type HandleDataRequestFunction,
  type HandleDocumentRequestFunction,
  type HandleErrorFunction,
} from "react-router";

export const streamTimeout = 5_000;

export const handleError: HandleErrorFunction = (
  error,
  { context, request },
) => {
  if (request.signal.aborted || error instanceof Response) {
    return;
  }
  if (isRouteErrorResponse(error)) {
    // Router also dispatches ErrorResponse wrappers for internal failures.
    if (error.status < 500 || !("error" in error) || !error.error) {
      return;
    }
    error = error.error;
  }
  context.requestContext?.reportUnexpectedError(error, "router");
};

function safeErrorResponse(
  body: ReadableStream<Uint8Array> | null | undefined,
) {
  // Drain without sending so Router's encoder can finish and clear its timer.
  void body?.pipeTo(new WritableStream()).catch(() => {});
  return new Response("Unexpected Server Error", {
    status: 500,
    headers: { "Cache-Control": "no-store" },
  });
}

// Router 7 sanitizes Error instances. Other thrown values can be serialized
// verbatim, so replace that failure response before its stream is sent.
export const handleDataRequest: HandleDataRequestFunction = (
  response,
  { context },
) =>
  context.requestContext?.requiresSafeErrorResponse
    ? safeErrorResponse(response.body)
    : response;

const handleRequest: HandleDocumentRequestFunction = (
  request,
  responseStatusCode,
  responseHeaders,
  routerContext,
  loadContext,
) => {
  if (loadContext.requestContext?.requiresSafeErrorResponse) {
    return safeErrorResponse(routerContext.serverHandoffStream);
  }
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  return new Promise<Response>((resolve, reject) => {
    let shellRendered = false;
    const earlyErrors: unknown[] = [];
    const userAgent = request.headers.get("user-agent");
    // Bots and SPA mode receive a complete document.
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode
        ? "onAllReady"
        : "onShellReady";

    // Let Router's rejected boundaries flush before aborting React's render.
    const timeoutId = setTimeout(abortRender, streamTimeout + 1_000);
    function cleanup() {
      clearTimeout(timeoutId);
      request.signal.removeEventListener("abort", abortRender);
    }

    function abortRender() {
      cleanup();
      abort();
    }

    function reportRenderError(error: unknown) {
      if (!request.signal.aborted) {
        loadContext.requestContext?.reportUnexpectedError(error, "render");
      }
    }

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        [readyOption]() {
          shellRendered = true;
          // A recoverable error before the shell can still produce a document.
          earlyErrors.forEach(reportRenderError);
          earlyErrors.length = 0;

          const body = new PassThrough();
          body.once("finish", cleanup);
          body.once("close", cleanup);

          const stream = createReadableStreamFromReadable(body);
          responseHeaders.set("Content-Type", "text/html");
          pipe(body);
          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
        },
        onShellError(error: unknown) {
          // Router handles unrecoverable failures before the response starts.
          cleanup();
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          if (shellRendered) {
            reportRenderError(error);
          } else {
            earlyErrors.push(error);
          }
        },
      },
    );
    request.signal.addEventListener("abort", abortRender, { once: true });
    if (request.signal.aborted) {
      abortRender();
    }
  });
};

export default handleRequest;

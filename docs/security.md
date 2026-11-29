# Application Security

These requirements apply as the corresponding capabilities are implemented. Authentication and other unresolved technology choices remain in [architecture](architecture.md).

## Trust boundaries

- Validate external input at its boundary, including route parameters, query/form bodies, environment configuration and third-party data used by the application. Use Zod where appropriate; TypeScript types do not validate runtime values.
- Define public and protected operations explicitly. Enforce authentication where required and authorization for the actual resource/action on the server; scope access to the owner or tenant where applicable.
- Keep secrets and privileged capabilities out of client bundles. Use placeholders in environment examples; never commit credentials.
- Keep HTTP credentials scoped to the intended destination. Assess server-side request forgery (SSRF), injection, cross-site request forgery (CSRF), upload risks and, where relevant, XSS/content injection when introducing endpoints or integrations.

### Public notes requests

The example's server-side availability guard runs before list or mutation handling. Enabled notes are shared and public. Mutations accept only POST with an exact `Origin` match to the configured `APP_ORIGIN` and a UTF-8 URL-encoded form. The origin check protects browser submissions across origins. Public callers with direct HTTP clients can still mutate enabled notes.

The entire mutation body is limited to 8,192 bytes, including field names, encoding and every extra field. The native request handler checks declared length before reading and counts actual bytes while reading before form parsing. It stops reading at the limit violation and closes the upload after returning HTTP 413. The notes field separately has a 500-Unicode-character limit, matching PostgreSQL. Note text is rendered as plain text and excluded from request logs.

## Errors and observability

- Distinguish expected validation failures, framework redirects/responses and unexpected errors. Catch errors when handling or translating them adds value; preserve framework control flow instead of turning every failure into a generic response.
- Return safe user-facing errors without stack traces or internal details. Log unexpected failures with useful context and request/correlation IDs, avoiding duplicate reporting at every layer.
- Redact credentials, cookies, authorization headers and sensitive personal data. Request/response logging should use selected safe metadata rather than raw payloads by default.
- Validate required environment values at startup; non-null assertions do not provide fail-fast validation.

## Change review

Assess access-control, secret exposure and data-loss implications for affected changes. When introducing or upgrading packages, assess dependency and supply-chain security risks; dependency selection and justification remain in [conventions](conventions.md). Include relevant failure-path tests under [testing](testing.md) and follow the migration safeguards in [architecture](architecture.md).

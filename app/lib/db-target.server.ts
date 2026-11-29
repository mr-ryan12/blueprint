import pg from "pg";

const identifier = "[a-z_][a-z0-9_]{0,62}";
const endpoint = "127\\.0\\.0\\.1:([1-9][0-9]{0,4})";
const identityPattern = new RegExp(
  `^${endpoint}/(${identifier})/(${identifier})$`,
);
const urlPattern = new RegExp(
  `^postgres(?:ql)?://(${identifier}):((?:[a-zA-Z0-9._~-]|%[0-9a-fA-F]{2})+)@${endpoint}/(${identifier})$`,
);
const reservedDatabases = new Set(["postgres", "template0", "template1"]);
const reservedRole = (role: string) =>
  role === "postgres" || role.startsWith("pg_");

export type DatabaseTargetKind = "development" | "shadow" | "test";

interface TargetIdentity {
  readonly port: number;
  readonly database: string;
  readonly role: string;
}

export interface DatabaseTarget extends TargetIdentity {
  readonly kind: DatabaseTargetKind;
  readonly url: string;
}

export class DatabaseTargetError extends Error {}

function parseIdentity(
  source: NodeJS.ProcessEnv,
  field: string,
): TargetIdentity {
  const value = source[field] ?? "";
  const match = identityPattern.exec(value);
  if (
    match === null ||
    match[0] !== value ||
    Number(match[1]) > 65535 ||
    reservedDatabases.has(match[2]) ||
    reservedRole(match[3])
  ) {
    throw new DatabaseTargetError(
      `Set ${field} to an explicit 127.0.0.1:<port>/<database>/<role> identity.`,
    );
  }
  return { port: Number(match[1]), database: match[2], role: match[3] };
}

function parseTarget(
  source: NodeJS.ProcessEnv,
  kind: DatabaseTargetKind,
  identity: TargetIdentity,
  urlField: string,
): DatabaseTarget {
  const url = source[urlField] ?? "";
  const match = urlPattern.exec(url);
  if (
    match === null ||
    match[0] !== url ||
    Number(match[3]) !== identity.port ||
    match[4] !== identity.database ||
    match[1] !== identity.role
  ) {
    throw new DatabaseTargetError(
      `Set ${urlField} to a loopback PostgreSQL URL with a password and the configured database, port and role. URL options are disallowed.`,
    );
  }
  try {
    if (decodeURIComponent(match[2]).includes("\0")) throw new Error();
  } catch {
    throw new DatabaseTargetError(
      `Set a valid encoded password in ${urlField}.`,
    );
  }
  return { ...identity, kind, url };
}

function requireDistinct(first: TargetIdentity, second: TargetIdentity) {
  if (
    first.port === second.port &&
    (first.database === second.database || first.role === second.role)
  ) {
    throw new DatabaseTargetError(
      "Use a separate database and role for each target on the same server.",
    );
  }
}

export function selectDatabaseTarget(
  kind: DatabaseTargetKind,
  source: NodeJS.ProcessEnv,
): DatabaseTarget {
  const development = parseIdentity(source, "DB_DEVELOPMENT_TARGET");
  if (kind === "development") {
    for (const field of ["DB_TEST_TARGET", "DB_SHADOW_TARGET"]) {
      if (source[field] !== undefined) {
        requireDistinct(development, parseIdentity(source, field));
      }
    }
    return parseTarget(source, kind, development, "DATABASE_URL");
  }

  if (source.DATABASE_URL !== undefined) {
    parseTarget(source, "development", development, "DATABASE_URL");
  }

  const identityField = kind === "test" ? "DB_TEST_TARGET" : "DB_SHADOW_TARGET";
  const urlField =
    kind === "test" ? "TEST_DATABASE_URL" : "SHADOW_DATABASE_URL";
  const identity = parseIdentity(source, identityField);
  requireDistinct(identity, development);

  const otherIdentityField =
    kind === "test" ? "DB_SHADOW_TARGET" : "DB_TEST_TARGET";
  if (source[otherIdentityField] !== undefined) {
    requireDistinct(identity, parseIdentity(source, otherIdentityField));
  }
  return parseTarget(source, kind, identity, urlField);
}

interface ObservedTarget {
  address: string;
  port: number;
  database: string;
  role: string;
  session_role: string;
  version: string;
  owns_database: boolean;
  can_create: boolean;
  elevated: boolean;
  has_memberships: boolean;
  can_connect_elsewhere: boolean;
  allows_other_logins: boolean;
}

export async function withVerifiedDatabaseTarget<Result>(
  target: DatabaseTarget,
  run: (client: pg.Client) => Promise<Result>,
): Promise<Result> {
  const client = new pg.Client({
    connectionString: target.url,
    connectionTimeoutMillis: 2_000,
    statement_timeout: 5_000,
    query_timeout: 6_000,
    options: "-c statement_timeout=5000 -c search_path=pg_catalog,public",
    ssl: false,
  });
  // An idle connection can fail before the callback issues its next query.
  client.on("error", () => {});
  try {
    let observed: ObservedTarget | undefined;
    try {
      await client.connect();
      const result = await client.query<ObservedTarget>(`
        SELECT host(inet_server_addr()) AS address, inet_server_port() AS port,
          current_database() AS database, current_user AS role,
          session_user AS session_role, current_setting('server_version_num') AS version,
          d.datdba = r.oid AS owns_database,
          has_schema_privilege(r.oid, 'public', 'CREATE') AS can_create,
          (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS elevated,
          EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = r.oid) AS has_memberships,
          EXISTS (
            SELECT FROM pg_catalog.pg_database AS other
            WHERE other.datallowconn AND other.oid <> d.oid
              AND has_database_privilege(r.oid, other.oid, 'CONNECT')
          ) AS can_connect_elsewhere,
          (EXISTS (
            SELECT FROM pg_catalog.aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) AS access
            WHERE access.grantee = 0 AND access.privilege_type = 'CONNECT'
          ) OR EXISTS (
            SELECT FROM pg_catalog.pg_roles AS other
            WHERE other.rolcanlogin AND NOT other.rolsuper AND other.oid <> r.oid
              AND has_database_privilege(other.oid, d.oid, 'CONNECT')
          )) AS allows_other_logins
        FROM pg_catalog.pg_database AS d, pg_catalog.pg_roles AS r
        WHERE d.datname = current_database() AND r.rolname = current_user
      `);
      observed = result.rows[0];
    } catch {
      throw new DatabaseTargetError(
        "Could not verify the selected PostgreSQL target.",
      );
    }

    if (
      observed === undefined ||
      observed.address !== "127.0.0.1" ||
      observed.port !== target.port ||
      observed.database !== target.database ||
      observed.role !== target.role ||
      observed.session_role !== target.role ||
      observed.version !== "180006" ||
      !observed.owns_database ||
      !observed.can_create ||
      observed.elevated ||
      observed.has_memberships ||
      (target.kind !== "development" &&
        (observed.can_connect_elsewhere || observed.allows_other_logins))
    ) {
      throw new DatabaseTargetError(
        "PostgreSQL target identity, version or privileges do not match the selected target.",
      );
    }

    return await run(client);
  } finally {
    await client.end();
  }
}

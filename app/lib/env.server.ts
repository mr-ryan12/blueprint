import { isIP } from "node:net";
import { z } from "zod";

const hostnamePattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i;

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "production"]),
  DATABASE_URL: z.string().refine((value) => {
    const url = URL.parse(value);
    return (
      /^postgres(?:ql)?:\/\//.test(value) &&
      !/\s|%(?![\da-f]{2})/i.test(value) &&
      url !== null &&
      url.hostname !== "" &&
      url.pathname.length > 1 &&
      url.hash === ""
    );
  }),
  HOST: z
    .string()
    .refine(
      (value) =>
        isIP(value) !== 0 ||
        (value.length <= 253 && hostnamePattern.test(value)),
    )
    .optional(),
  PORT: z
    .string()
    .regex(/^\d+$/)
    .default("3000")
    .transform(Number)
    .pipe(z.int().min(1).max(65535)),
  APP_ORIGIN: z
    .string()
    .refine(
      (value) =>
        /^https?:\/\/[^/\\?#@\s]+\/?$/.test(value) && URL.canParse(value),
    )
    .transform((value) => new URL(value).origin),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  EXAMPLE_NOTES_ENABLED: z.enum(["true", "false"]).optional(),
});

const fieldGuidance = {
  NODE_ENV: "Set to development or production.",
  DATABASE_URL:
    "Set a postgres:// or postgresql:// URL with a host and database name.",
  HOST: "Use an IP address or hostname without a port.",
  PORT: "Use a decimal integer between 1 and 65535.",
  APP_ORIGIN:
    "Set an HTTP(S) origin with no credentials, path, query or fragment.",
  LOG_LEVEL: "Use fatal, error, warn, info, debug, trace or silent.",
  EXAMPLE_NOTES_ENABLED: "Use true or false.",
} satisfies Record<keyof z.input<typeof environmentSchema>, string>;

export class EnvironmentError extends Error {}

export function parseEnvironment(source: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(source);
  if (!result.success) {
    const fields = new Set(result.error.issues.map((issue) => issue.path[0]));
    const diagnostics = Object.entries(fieldGuidance)
      .filter(([field]) => fields.has(field))
      .map(([field, guidance]) => `- ${field}. ${guidance}`);
    throw new EnvironmentError(
      ["Invalid startup configuration.", ...diagnostics].join("\n"),
    );
  }

  const env = result.data;
  const development = env.NODE_ENV === "development";
  return {
    mode: env.NODE_ENV,
    databaseUrl: env.DATABASE_URL,
    host: env.HOST ?? (development ? "127.0.0.1" : "0.0.0.0"),
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    settings: Object.freeze({
      trustedOrigin: env.APP_ORIGIN,
      exampleNotesEnabled:
        env.EXAMPLE_NOTES_ENABLED === undefined
          ? development
          : env.EXAMPLE_NOTES_ENABLED === "true",
    }),
  };
}

export type AppSettings = ReturnType<typeof parseEnvironment>["settings"];

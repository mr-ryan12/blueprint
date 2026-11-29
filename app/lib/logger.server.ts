import pino, { type LevelWithSilent } from "pino";

export function createLogger(level: LevelWithSilent, pretty: boolean) {
  return pino({
    level,
    base: undefined,
    transport: pretty
      ? {
          target: "pino-pretty",
          options: { colorize: process.stdout.isTTY === true },
        }
      : undefined,
  });
}

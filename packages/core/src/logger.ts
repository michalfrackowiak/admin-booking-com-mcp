import pino from "pino";

export type Logger = pino.Logger;

/** Create the root logger. Child loggers use `logger.child({ module: "..." })`. */
export function createLogger(level: string = "info"): Logger {
  return pino({
    level,
    base: undefined, // keep logs lean; pid/hostname add nothing locally
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

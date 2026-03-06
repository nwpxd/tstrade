import pino from 'pino';
import { mkdirSync } from 'fs';

mkdirSync('logs', { recursive: true });

export const logger = pino({
  level: 'info',
  transport: {
    targets: [
      {
        target: 'pino-pretty',
        level: 'info',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss',
          ignore: 'pid,hostname',
        },
      },
      {
        target: 'pino/file',
        level: 'info',
        options: { destination: 'logs/bot.log', mkdir: true },
      },
    ],
  },
});

export const orderLogger = pino({
  level: 'info',
  transport: {
    target: 'pino/file',
    options: { destination: 'logs/orders.log', mkdir: true },
  },
});

export function createLogger(name: string) {
  return logger.child({ name });
}

import { LogLevel } from '@nestjs/common';

type SupportedLogLevel = 'error' | 'warn' | 'log' | 'debug' | 'verbose';

const defaultLogLevels: LogLevel[] = ['log', 'warn', 'error', 'fatal'];

const levelMap: Record<SupportedLogLevel, LogLevel[]> = {
  error: ['error', 'fatal'],
  warn: ['warn', 'error', 'fatal'],
  log: defaultLogLevels,
  debug: ['debug', 'log', 'warn', 'error', 'fatal'],
  verbose: ['verbose', 'debug', 'log', 'warn', 'error', 'fatal'],
};

export function createLogLevels(level: string): LogLevel[] {
  return levelMap[level as SupportedLogLevel] ?? defaultLogLevels;
}

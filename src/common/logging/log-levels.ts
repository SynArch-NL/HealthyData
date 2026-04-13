import { LogLevel } from '@nestjs/common';

const levelMap: Record<string, LogLevel[]> = {
  error: ['error', 'fatal'],
  warn: ['warn', 'error', 'fatal'],
  log: ['log', 'warn', 'error', 'fatal'],
  debug: ['debug', 'log', 'warn', 'error', 'fatal'],
  verbose: ['verbose', 'debug', 'log', 'warn', 'error', 'fatal'],
};

export function createLogLevels(level: string): LogLevel[] {
  return levelMap[level] ?? levelMap.log;
}


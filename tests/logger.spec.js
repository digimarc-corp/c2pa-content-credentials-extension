import { test, expect } from '@playwright/test';
import Logger from '../src/lib/logger.js';

test('logs readable context without adding a caller stack frame', () => {
  const originalWarn = console.warn;
  const calls = [];
  console.warn = (...args) => { calls.push(args); };
  try {
    Logger.setLevel(Logger.LOG_LEVELS.WARN);
    Logger.warn('Image lookup failed', { imageId: 'image-1' });
  } finally {
    console.warn = originalWarn;
  }

  expect(calls).toHaveLength(1);
  expect(calls[0]).toHaveLength(1);
  expect(calls[0][0]).toMatch(/^\[.+\] \[WARN\] Image lookup failed \{"imageId":"image-1"\}$/);
});

test('formats errors, circular data and repeated references', () => {
  const originalError = console.error;
  const calls = [];
  console.error = (...args) => { calls.push(args); };
  try {
    Logger.setLevel(Logger.LOG_LEVELS.ERROR);
    const shared = { value: 1n };
    const context = { error: new Error('Lookup failed'), first: shared, second: shared };
    context.self = context;
    Logger.error('Lookup error', context);
  } finally {
    console.error = originalError;
  }

  const context = JSON.parse(calls[0][0].slice(calls[0][0].indexOf('{')));
  expect(context.error).toMatchObject({ name: 'Error', message: 'Lookup failed' });
  expect(context.first).toEqual({ value: '1n' });
  expect(context.second).toEqual({ value: '1n' });
  expect(context.self).toBe('[Circular]');
});

test('reports formatting failures without losing the log message', () => {
  const originalWarn = console.warn;
  const calls = [];
  console.warn = (...args) => { calls.push(args); };
  try {
    Logger.setLevel(Logger.LOG_LEVELS.WARN);
    const context = { get value() { throw new Error('Unavailable'); } };
    Logger.warn('Lookup warning', context);
  } finally {
    console.warn = originalWarn;
  }

  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toContain('Could not format log context');
  expect(calls[1][0]).toContain('Lookup warning [Unserializable log value]');
});

test('does not format context for suppressed log levels', () => {
  let accessed = false;
  const context = { get value() { accessed = true; return 'value'; } };
  Logger.setLevel(Logger.LOG_LEVELS.WARN);
  Logger.debug('Diagnostic', context);
  expect(accessed).toBe(false);
});

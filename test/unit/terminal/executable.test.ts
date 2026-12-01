import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findExecutable } from '../../../src/terminal/executable';

let dir: string;
let tool: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbpr-exe-'));
  tool = path.join(dir, 'fake-claude');
  fs.writeFileSync(tool, '#!/bin/sh\n');
  fs.chmodSync(tool, 0o755);
  fs.writeFileSync(path.join(dir, 'not-exec'), 'x');
  fs.chmodSync(path.join(dir, 'not-exec'), 0o644);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('findExecutable', () => {
  it('finds a bare name on PATH', () => {
    expect(findExecutable('fake-claude', { PATH: `/nonexistent:${dir}` })).toBe(tool);
  });

  it('accepts an explicit path', () => {
    expect(findExecutable(tool, { PATH: '' })).toBe(tool);
  });

  it('returns undefined for missing or non-executable programs', () => {
    expect(findExecutable('nope-nope', { PATH: dir })).toBeUndefined();
    expect(findExecutable('not-exec', { PATH: dir })).toBeUndefined();
    expect(findExecutable(path.join(dir, 'missing'), { PATH: dir })).toBeUndefined();
  });
});

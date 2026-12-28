import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoAvailable } from './transport';

const win = window as unknown as Record<string, unknown>;

describe('demoAvailable', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete win.__TAURI_INTERNALS__;
  });

  it('shows the demo in the browser mock, even in a production build', () => {
    vi.stubEnv('DEV', false);
    expect(demoAvailable()).toBe(true);
  });

  it('shows the demo in tauri dev', () => {
    win.__TAURI_INTERNALS__ = {};
    vi.stubEnv('DEV', true);
    expect(demoAvailable()).toBe(true);
  });

  it('hides the demo in a release build of the app', () => {
    win.__TAURI_INTERNALS__ = {};
    vi.stubEnv('DEV', false);
    expect(demoAvailable()).toBe(false);
  });
});

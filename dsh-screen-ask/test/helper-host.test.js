import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveElectronPath } from '../src/helper-host.js';

test('resolveElectronPath prefers explicit env override, then DSH_HOME/electron', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-screen-ask-eh-'));
  try {
    const custom = join(dir, 'custom-electron');
    writeFileSync(custom, '', 'utf8');
    const home = join(dir, 'dsh-home');
    mkdirSync(join(home, 'electron'), { recursive: true });
    const rel = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron') : 'electron';
    const internal = join(home, 'electron', rel);
    mkdirSync(join(internal, '..'), { recursive: true });
    writeFileSync(internal, '', 'utf8');

    assert.equal(resolveElectronPath({ DSH_SCREEN_ASK_ELECTRON_PATH: custom, DSH_HOME: home }), custom);
    assert.equal(resolveElectronPath({ DSH_PET_ELECTRON_PATH: custom, DSH_HOME: home }), custom);
    assert.equal(resolveElectronPath({ DSH_SCREEN_ASK_ELECTRON_PATH: join(dir, 'missing'), DSH_HOME: home }), internal);
    const old = process.env.DSH_HOME;
    try {
      process.env.DSH_HOME = home;
      assert.equal(resolveElectronPath({}), internal);
    } finally {
      if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

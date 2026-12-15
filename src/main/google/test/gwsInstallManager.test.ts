/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

/**
 * @file gwsInstallManager.test.ts
 * @description gws 安装协调器测试：单次进行中安装、进度补发、失败冷却与强制重试、同步抛错与等待
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GwsInstallError } from '../gwsInstaller';
import { GWS_INSTALL_RETRY_COOLDOWN_MS, configureGwsInstall, ensureGwsInstalled, waitForGwsInstall } from '../gwsInstallManager';
import type { GwsInstallProgress } from '../../../shared/gwsInstallTypes';

const install = vi.fn<(onProgress: (progress: GwsInstallProgress) => void) => Promise<string>>();
const broadcastProgress = vi.fn<(progress: GwsInstallProgress) => void>();
const onInstalled = vi.fn<() => void>();
let clock = 0;

beforeEach(() => {
  clock = 1_000;
  install.mockReset().mockResolvedValue('C:\\app\\gws\\bin\\gws.exe');
  broadcastProgress.mockReset();
  onInstalled.mockReset();
  configureGwsInstall({ install, broadcastProgress, onInstalled, now: () => clock });
});

afterEach(() => {
  configureGwsInstall(null);
});

describe('ensureGwsInstalled', () => {
  it('reports a failure instead of hanging when no installer is configured', async () => {
    configureGwsInstall(null);

    await expect(ensureGwsInstalled()).resolves.toMatchObject({ ok: false, code: 'unknown' });
  });

  it('runs a single install for concurrent callers and replays the latest progress to late joiners', async () => {
    let finish: (path: string) => void = () => {};
    install.mockImplementation((onProgress) => new Promise((resolve) => {
      onProgress({ phase: 'download', received: 10, total: 100 });
      finish = resolve;
    }));

    const first = ensureGwsInstalled();
    broadcastProgress.mockClear();
    const second = ensureGwsInstalled(true);

    expect(second).toBe(first);
    expect(broadcastProgress).toHaveBeenCalledExactlyOnceWith({ phase: 'download', received: 10, total: 100 });
    finish('C:\\app\\gws\\bin\\gws.exe');
    await expect(first).resolves.toEqual({ ok: true });
    expect(install).toHaveBeenCalledOnce();
    expect(onInstalled).toHaveBeenCalledOnce();
  });

  it('reuses a recent failure for automatic callers and retries after the cooldown', async () => {
    install.mockRejectedValueOnce(new GwsInstallError('runtime', 'needs VC++'));
    const failure = { ok: false, code: 'runtime', detail: 'needs VC++' };

    await expect(ensureGwsInstalled()).resolves.toEqual(failure);
    clock += GWS_INSTALL_RETRY_COOLDOWN_MS - 1;
    await expect(ensureGwsInstalled()).resolves.toEqual(failure);
    expect(install).toHaveBeenCalledOnce();

    clock += 1;
    await expect(ensureGwsInstalled()).resolves.toEqual({ ok: true });
    expect(install).toHaveBeenCalledTimes(2);
    expect(onInstalled).toHaveBeenCalledOnce();
  });

  it('skips the cooldown when the user retries', async () => {
    install.mockRejectedValueOnce(new GwsInstallError('network', 'download timed out'));

    await ensureGwsInstalled();
    await expect(ensureGwsInstalled(true)).resolves.toEqual({ ok: true });
    expect(install).toHaveBeenCalledTimes(2);
  });

  it('maps non-installer errors to unknown and recovers when install throws synchronously', async () => {
    install.mockImplementationOnce(() => {
      throw new Error('EACCES');
    });

    await expect(ensureGwsInstalled()).resolves.toEqual({ ok: false, code: 'unknown', detail: 'EACCES' });
    await expect(ensureGwsInstalled(true)).resolves.toEqual({ ok: true });
  });
});

describe('waitForGwsInstall', () => {
  it('resolves immediately when nothing is installing and never starts an install', async () => {
    await waitForGwsInstall();

    expect(install).not.toHaveBeenCalled();
  });

  it('waits for the install in progress', async () => {
    let finish: (path: string) => void = () => {};
    install.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const pending = ensureGwsInstalled();
    let waited = false;

    const waiting = (async () => {
      await waitForGwsInstall();
      waited = true;
    })();
    await Promise.resolve();
    expect(waited).toBe(false);
    finish('C:\\app\\gws\\bin\\gws.exe');
    await pending;
    await waiting;
    expect(waited).toBe(true);
  });
});

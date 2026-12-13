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
 * @file googleSettingsSection.test.tsx
 * @description Google 账号区块测试：三张卡片、登录按钮调用桥接、状态展示、重新检查与 gws 自动安装
 * @author 鸡哥
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  googleOpenLogin: vi.fn(),
  gcalStatus: vi.fn(),
  googleInstallGws: vi.fn(),
  onSettingsChanged: vi.fn(),
  progressListener: null as ((channel: string, value: unknown) => void) | null,
}));

vi.hoisted(() => {
  vi.stubGlobal('window', { api });
});

vi.mock('../../mail/GmailReminderCard', () => ({ GmailReminderCard: () => null }));
vi.mock('../../app/components/GoogleCalendarSyncCard', () => ({ GoogleCalendarSyncCard: () => null }));

import { flushEffects, render, nodes, text, trigger } from '../../../../../test/componentHarness';
import { GoogleSettingsSection } from '../GoogleSettingsSection';
import { GmailReminderCard } from '../../mail/GmailReminderCard';
import { GoogleCalendarSyncCard } from '../../app/components/GoogleCalendarSyncCard';

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

async function mount(status: unknown) {
  api.gcalStatus.mockResolvedValue(status);
  render(GoogleSettingsSection);
  flushEffects();
  await settle();
  return render(GoogleSettingsSection);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.googleOpenLogin.mockResolvedValue('opened');
  api.googleInstallGws.mockResolvedValue({ ok: true });
  api.onSettingsChanged.mockImplementation((listener: (channel: string, value: unknown) => void) => {
    api.progressListener = listener;
    return () => {};
  });
});

/**
 * 挂载缺失 gws 的区块，让安装请求保持进行中，便于观察进度
 * @returns 用于结束安装的回调
 */
async function mountInstalling(): Promise<(result: unknown) => void> {
  let finish: (result: unknown) => void = () => {};
  api.googleInstallGws.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await mount({ ok: true, data: { available: false, loggedIn: false } });
  flushEffects();
  await settle();
  return finish;
}

describe('GoogleSettingsSection', () => {
  it('renders the status card with the Gmail and calendar cards', async () => {
    const tree = await mount({ ok: true, data: { available: true, loggedIn: true } });

    expect(text(tree)).toContain('settings.google.title');
    expect(nodes(tree, GmailReminderCard)).toHaveLength(1);
    expect(nodes(tree, GoogleCalendarSyncCard)).toHaveLength(1);
  });

  it('shows the logged-in status', async () => {
    const tree = await mount({ ok: true, data: { available: true, loggedIn: true } });

    expect(text(tree)).toContain('settings.google.status.loggedIn');
  });

  it('shows not-logged-in, missing and error statuses', async () => {
    expect(text(await mount({ ok: true, data: { available: true, loggedIn: false } }))).toContain('settings.google.status.notLoggedIn');
    expect(text(await mount({ ok: true, data: { available: false, loggedIn: false } }))).toContain('settings.google.status.missing');
    expect(text(await mount({ ok: false, error: 'boom' }))).toContain('settings.google.status.error');
  });

  it('opens the login through the bridge without installing when gws exists', async () => {
    const tree = await mount({ ok: true, data: { available: true, loggedIn: false } });

    trigger(tree, 'button', 'onClick');
    await settle();

    expect(api.googleOpenLogin).toHaveBeenCalledOnce();
    expect(api.googleInstallGws).not.toHaveBeenCalled();
  });

  it('installs gws automatically once when it is missing and shows download progress', async () => {
    await mountInstalling();

    expect(api.googleInstallGws).toHaveBeenCalledOnce();
    expect(text(render(GoogleSettingsSection))).toContain('settings.google.install.downloading');

    api.progressListener?.('google:gws-install-progress', { phase: 'download', received: 50, total: 200 });
    expect(text(render(GoogleSettingsSection))).toContain('"percent":25');

    flushEffects();
    await settle();
    expect(api.googleInstallGws).toHaveBeenCalledOnce();
  });

  it('re-checks the status after a successful install', async () => {
    const finish = await mountInstalling();
    api.gcalStatus.mockResolvedValue({ ok: true, data: { available: true, loggedIn: false } });

    finish({ ok: true });
    await settle();

    expect(text(render(GoogleSettingsSection))).toContain('settings.google.status.notLoggedIn');
    expect(text(render(GoogleSettingsSection))).not.toContain('settings.google.install.');
  });

  it('shows a localized error with the detail and retries on demand', async () => {
    const finish = await mountInstalling();

    finish({ ok: false, code: 'network', detail: 'download failed with HTTP 503' });
    await settle();

    const tree = render(GoogleSettingsSection);
    expect(text(tree)).toContain('settings.google.install.failed.network');
    expect(text(tree)).toContain('HTTP 503');
    api.googleInstallGws.mockResolvedValue({ ok: true });
    (nodes(tree, 'button')[2].props.onClick as () => void)();
    await settle();
    expect(api.googleInstallGws).toHaveBeenCalledTimes(2);
  });

  it('shows an error instead of hanging when the install bridge rejects', async () => {
    const finish = await mountInstalling();

    finish(Promise.reject(new Error('ipc closed')));
    await settle();

    expect(text(render(GoogleSettingsSection))).toContain('settings.google.install.failed.unknown');
  });

  it('warns when gws has no OAuth client configured', async () => {
    const tree = await mount({ ok: true, data: { available: true, loggedIn: false, clientConfigured: false } });

    expect(text(tree)).toContain('settings.google.clientMissing');
  });

  it('re-queries the status when recheck is pressed', async () => {
    const tree = await mount({ ok: true, data: { available: true, loggedIn: false } });
    api.gcalStatus.mockClear();
    api.gcalStatus.mockResolvedValue({ ok: true, data: { available: true, loggedIn: true } });

    (nodes(tree, 'button')[1].props.onClick as () => void)();
    await settle();

    expect(api.gcalStatus).toHaveBeenCalledOnce();
    expect(text(render(GoogleSettingsSection))).toContain('settings.google.status.loggedIn');
  });

  it('clears a stale install failure when recheck finds gws available', async () => {
    const finish = await mountInstalling();
    finish({ ok: false, code: 'network', detail: 'download timed out' });
    await settle();
    expect(text(render(GoogleSettingsSection))).toContain('settings.google.install.failed.network');

    api.gcalStatus.mockResolvedValue({ ok: true, data: { available: true, loggedIn: false } });
    (nodes(render(GoogleSettingsSection), 'button')[1].props.onClick as () => void)();
    await settle();

    const updated = text(render(GoogleSettingsSection));
    expect(updated).toContain('settings.google.status.notLoggedIn');
    expect(updated).not.toContain('settings.google.install.failed');
  });
});

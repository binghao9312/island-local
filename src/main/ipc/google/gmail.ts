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
 * @file gmail.ts
 * @description Gmail 新邮件提醒 IPC 处理器：开关持久化、立即检查与状态查询；以及 gws 登录、自动安装与启动时是否需要安装的判断
 * @author 鸡哥
 */

import { ipcMain } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { ensureGwsInstalled } from '../../google/gwsInstallManager';
import { openGwsLoginTerminal, resolveGwsBinary } from '../../google/gwsRunner';
import type { GmailReminderService } from '../../google/gmailService';
import type { GwsInstallResult } from '../../../shared/gwsInstallTypes';

/** Gmail 新邮件提醒 IPC 注册依赖 */
interface RegisterGmailIpcHandlersOptions {
  storeDir: string;
  enabledStoreKey: string;
  service: GmailReminderService;
}

/**
 * 读取 Gmail 提醒开关。未保存过时默认开启当且仅当找到 gws。
 * @param storeDir - 存储目录
 * @param enabledStoreKey - 开关存储键名
 * @returns 是否启用 Gmail 新邮件提醒
 */
export function isGmailRemindersEnabled(storeDir: string, enabledStoreKey: string): boolean {
  const filePath = join(storeDir, `${enabledStoreKey}.json`);
  try {
    if (!existsSync(filePath)) return resolveGwsBinary() !== null;
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    return typeof data === 'boolean' ? data : resolveGwsBinary() !== null;
  } catch {
    return resolveGwsBinary() !== null;
  }
}

/**
 * 读取存储中明确保存的布尔开关
 * @param filePath - 存储文件路径
 * @returns 保存为 true 时返回 true；未保存、读取失败或其他值返回 false
 */
function readStoredTrue(filePath: string): boolean {
  try {
    return existsSync(filePath) && JSON.parse(readFileSync(filePath, 'utf-8')) === true;
  } catch {
    return false;
  }
}

/**
 * 判断用户是否使用过 Google 功能，用于决定启动时是否自动安装 gws。
 * @description 明确开启了 Gmail 提醒或 Google 日历同步，或 gws 配置目录（~/.config/gws）中已有 OAuth 客户端或登录凭据时为 true。
 * 从未使用 Google 功能的用户不会在启动时下载任何东西。
 * @param storeDir - 存储目录
 * @param storeKeys - Gmail 提醒与 Google 日历同步开关的存储键名
 * @param storeKeys.gmail - Gmail 提醒开关的存储键名
 * @param storeKeys.calendar - Google 日历同步开关的存储键名
 * @returns 是否应在缺少 gws 时于启动时自动安装
 */
export function isGoogleFeatureInUse(storeDir: string, storeKeys: { gmail: string; calendar: string }): boolean {
  if (readStoredTrue(join(storeDir, `${storeKeys.gmail}.json`))) return true;
  if (readStoredTrue(join(storeDir, `${storeKeys.calendar}.json`))) return true;
  const configDir = join(homedir(), '.config', 'gws');
  return ['client_secret.json', 'credentials.enc', 'credentials.json'].some((name) => existsSync(join(configDir, name)));
}

/**
 * 注册 Gmail 新邮件提醒相关的 IPC 处理器。
 * @param options - 存储目录、开关键名与提醒服务实例
 */
export function registerGmailIpcHandlers(options: RegisterGmailIpcHandlersOptions): void {
  ipcMain.handle('gmail:reminders-enabled:get', () => isGmailRemindersEnabled(options.storeDir, options.enabledStoreKey));

  ipcMain.handle('gmail:reminders-enabled:set', (_event, enabled: boolean) => {
    try {
      const filePath = join(options.storeDir, `${options.enabledStoreKey}.json`);
      writeFileSync(filePath, JSON.stringify(enabled, null, 2), 'utf-8');
    } catch (err) {
      console.error('[GmailReminders] persist error:', err);
      return false;
    }
    if (enabled) options.service.start();
    else options.service.stop();
    return true;
  });

  ipcMain.handle('gmail:check-now', () => options.service.checkNow());

  ipcMain.handle('gmail:status:get', () => options.service.getStatus());

  ipcMain.handle('google:open-login', () => openGwsLoginTerminal());

  // 设置页自动安装不强制，会复用后台安装的进行中结果或冷却期内的失败；重试按钮传 force=true。
  ipcMain.handle('google:install-gws', (_event, force?: unknown): Promise<GwsInstallResult> => {
    if (resolveGwsBinary()) return Promise.resolve({ ok: true });
    return ensureGwsInstalled(force === true);
  });
}

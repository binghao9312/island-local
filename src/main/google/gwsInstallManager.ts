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
 * @file gwsInstallManager.ts
 * @description gws 自动安装的单例协调器：启动检查、设置页与所有 gws 调用方共享同一次进行中的安装，
 * 失败结果在冷却时间内复用，避免后台轮询反复下载；用户主动重试时可跳过冷却。
 * @author 鸡哥
 */

import { GwsInstallError } from './gwsInstaller';
import type { GwsInstallProgress, GwsInstallResult } from '../../shared/gwsInstallTypes';

/** 自动（非用户主动）安装失败后，再次自动尝试前的等待时间 */
export const GWS_INSTALL_RETRY_COOLDOWN_MS = 10 * 60_000;

/** 安装协调器的依赖 */
export interface GwsInstallManagerOptions {
  /** 把 gws 安装到自管目录；失败时抛出 GwsInstallError */
  install: (onProgress: (progress: GwsInstallProgress) => void) => Promise<string>;
  /** 向所有窗口广播安装进度 */
  broadcastProgress: (progress: GwsInstallProgress) => void;
  /** 安装成功后的回调，例如启动 Gmail 提醒 */
  onInstalled?: () => void;
  /** 当前时间，测试时可注入 */
  now?: () => number;
}

let options: GwsInstallManagerOptions | null = null;
/** 进行中的安装；所有调用方共享 */
let installing: Promise<GwsInstallResult> | null = null;
/** 最近一次安装进度；新加入的调用方触发时补发 */
let lastProgress: GwsInstallProgress | null = null;
/** 最近一次失败结果与时间，用于冷却期内直接返回 */
let lastFailure: { result: GwsInstallResult; at: number } | null = null;

/**
 * 配置安装协调器；主进程启动时调用一次，传 null 表示清除（测试用）
 * @param next - 安装与广播依赖
 */
export function configureGwsInstall(next: GwsInstallManagerOptions | null): void {
  options = next;
  installing = null;
  lastProgress = null;
  lastFailure = null;
}

/**
 * 执行一次安装并把异常转换为结果结构
 * @param current - 安装依赖
 * @returns 安装结果
 */
async function runInstall(current: GwsInstallManagerOptions): Promise<GwsInstallResult> {
  const now = current.now ?? Date.now;
  try {
    await current.install((progress) => {
      lastProgress = progress;
      current.broadcastProgress(progress);
    });
  } catch (error) {
    console.error('[gws] install failed:', error);
    const result: GwsInstallResult = error instanceof GwsInstallError
      ? { ok: false, code: error.code, detail: error.message }
      : { ok: false, code: 'unknown', detail: error instanceof Error ? error.message : 'install failed' };
    lastFailure = { result, at: now() };
    return result;
  }
  lastFailure = null;
  current.onInstalled?.();
  return { ok: true };
}

/**
 * 确保 gws 已安装：加入进行中的安装，或在需要时开始新的安装
 * @description 调用方应先确认 gws 确实缺失。非强制调用在上次失败后的冷却期内直接返回该失败结果。
 * @param force - 用户主动重试时为 true，跳过失败冷却
 * @returns 安装结果；未配置协调器时返回 unknown 失败
 */
export function ensureGwsInstalled(force = false): Promise<GwsInstallResult> {
  if (installing) {
    if (lastProgress) options?.broadcastProgress(lastProgress);
    return installing;
  }
  if (!options) return Promise.resolve({ ok: false, code: 'unknown', detail: 'gws installer is not configured' });
  const now = options.now ?? Date.now;
  if (!force && lastFailure && now() - lastFailure.at < GWS_INSTALL_RETRY_COOLDOWN_MS) {
    return Promise.resolve(lastFailure.result);
  }
  const current = options;
  /**
   * 包装安装并在结束后清空进行中标记；runInstall 不会抛错，await 保证清空发生在 installing 赋值之后，即使 install 同步抛错
   * @returns 安装结果
   */
  const run = async (): Promise<GwsInstallResult> => {
    const result = await runInstall(current);
    installing = null;
    lastProgress = null;
    return result;
  };
  installing = run();
  return installing;
}

/**
 * 等待进行中的安装结束，不会开始新的安装
 * @returns 没有进行中的安装时立即完成
 */
export async function waitForGwsInstall(): Promise<void> {
  if (installing) await installing;
}

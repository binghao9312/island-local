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
 * @file gwsInstallTypes.ts
 * @description 自动安装 Google Workspace CLI（gws）时主进程与渲染进程共享的进度与结果类型
 * @author 鸡哥
 */

/** 设置变更广播中用于推送安装进度的频道名 */
export const GWS_INSTALL_PROGRESS_CHANNEL = 'google:gws-install-progress';

/**
 * 安装失败类别：unsupported 当前平台没有官方构建；network 下载失败或超时；
 * checksum 校验和不匹配；extract 解压失败；runtime Windows 缺少 VC++ 运行库；verify 安装后无法运行；unknown 其他错误（如目录无写权限）
 */
export type GwsInstallErrorCode = 'unsupported' | 'network' | 'checksum' | 'extract' | 'runtime' | 'verify' | 'unknown';

/** 安装阶段：download 下载压缩包；verify 校验 SHA-256；extract 解压并试运行 */
export type GwsInstallPhase = 'download' | 'verify' | 'extract';

/** 安装进度；total 为 null 表示服务器未提供文件大小 */
export interface GwsInstallProgress {
  phase: GwsInstallPhase;
  received: number;
  total: number | null;
}

/** 安装结果；失败时 detail 为便于排查的简短英文说明（HTTP 状态、退出码等） */
export type GwsInstallResult =
  | { ok: true }
  | { ok: false; code: GwsInstallErrorCode; detail: string };

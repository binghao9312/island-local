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
 * @file gwsInstaller.ts
 * @description 在应用自管目录中自动安装 Google Workspace CLI（gws）。
 * @description 与官方 npm 包 @googleworkspace/cli 的 install.js 相同：从 googleworkspace/cli 的 GitHub Release 下载
 * 对应平台的压缩包，用同一 Release 的 .sha256 文件校验后解压。不依赖用户电脑上的 Node.js 或 npm。
 * @author 鸡哥
 */

import { spawn } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { GwsInstallErrorCode, GwsInstallProgress } from '../../shared/gwsInstallTypes';

/** 固定安装的 gws 版本，与官方 npm 包 @googleworkspace/cli 的最新版本一致 */
export const GWS_VERSION = '0.22.5';

/** 官方 GitHub Release 下载前缀 */
const GWS_RELEASE_BASE = 'https://github.com/googleworkspace/cli/releases/download';

/**
 * 平台到官方构建产物的映射，取自官方 npm 包 package.json 的 supportedPlatforms。
 * Linux 统一使用 glibc 构建；Windows 只有 x64 构建。
 */
const GWS_ARTIFACTS: Record<string, { artifact: string; binary: string }> = {
  'win32-x64': { artifact: 'google-workspace-cli-x86_64-pc-windows-msvc.zip', binary: 'gws.exe' },
  'darwin-arm64': { artifact: 'google-workspace-cli-aarch64-apple-darwin.tar.gz', binary: 'gws' },
  'darwin-x64': { artifact: 'google-workspace-cli-x86_64-apple-darwin.tar.gz', binary: 'gws' },
  'linux-x64': { artifact: 'google-workspace-cli-x86_64-unknown-linux-gnu.tar.gz', binary: 'gws' },
  'linux-arm64': { artifact: 'google-workspace-cli-aarch64-unknown-linux-gnu.tar.gz', binary: 'gws' },
};

/** 下载连续无数据的最长等待时间，超过视为网络失败 */
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
/** 解压与试运行子进程的超时时间 */
const PROCESS_TIMEOUT_MS = 60_000;
/** Windows STATUS_DLL_NOT_FOUND：官方 gws.exe 依赖 VCRUNTIME140.dll，未安装 VC++ 运行库时以此退出码立即退出 */
const WIN_DLL_NOT_FOUND_EXIT_CODE = 0xC0000135;

/** 安装失败的类型化错误，detail 只含状态码或退出码等排查信息 */
export class GwsInstallError extends Error {
  readonly code: GwsInstallErrorCode;

  /**
   * 创建安装错误
   * @param code - 失败类别
   * @param message - 简短英文说明
   */
  constructor(code: GwsInstallErrorCode, message: string) {
    super(message);
    this.name = 'GwsInstallError';
    this.code = code;
  }
}

/** installGws 的依赖与回调 */
export interface InstallGwsOptions {
  /** 应用自管的 gws 根目录，安装后可执行文件位于 <dir>/bin */
  dir: string;
  /** 用于下载的 fetch；主进程传入 Electron net.fetch 以遵循系统代理 */
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  /** 进度回调 */
  onProgress?: (progress: GwsInstallProgress) => void;
  /** 平台，默认 process.platform */
  platform?: NodeJS.Platform;
  /** CPU 架构，默认 process.arch */
  arch?: string;
}

/**
 * 计算自管目录中的 gws 可执行文件路径
 * @param dir - 自管 gws 根目录
 * @param platform - 平台，默认 process.platform
 * @returns 可执行文件的绝对路径
 */
export function managedGwsBinaryPath(dir: string, platform: NodeJS.Platform = process.platform): string {
  return join(dir, 'bin', platform === 'win32' ? 'gws.exe' : 'gws');
}

/**
 * 下载 URL 内容到内存
 * @description 每收到一块数据就重置空闲计时器，长时间无数据则中止，保证不会无限挂起。
 * @param fetchImpl - fetch 实现
 * @param url - 下载地址
 * @param onChunk - 每次收到数据后的累计字节数与总字节数回调
 * @returns 下载内容
 * @throws GwsInstallError 网络失败、超时或非 2xx 状态时抛出 network
 */
async function download(
  fetchImpl: InstallGwsOptions['fetch'],
  url: string,
  onChunk?: (received: number, total: number | null) => void,
): Promise<Buffer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimer = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS);
  };
  armTimer();
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new GwsInstallError('network', `download failed with HTTP ${response.status}`);
    }
    const length = Number(response.headers.get('content-length'));
    const total = Number.isFinite(length) && length > 0 ? length : null;
    const chunks: Buffer[] = [];
    let received = 0;
    const reader = response.body.getReader();
    // 超时中止时主动取消读取，防止 fetch 实现不把中止信号传给响应体而让 read() 永远挂起。
    const cancelReader = async (): Promise<void> => {
      try {
        await reader.cancel();
      } catch {
        // 流已结束或已出错时取消会失败，读取循环会自行处理，这里无需再报错。
      }
    };
    controller.signal.addEventListener('abort', () => {
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- cancelReader 内部已捕获异常
      cancelReader();
    });
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- 流式读取必须逐块等待，才能上报进度并重置空闲计时器
      const { done, value } = await reader.read();
      if (done) break;
      armTimer();
      chunks.push(Buffer.from(value));
      received += value.byteLength;
      onChunk?.(received, total);
    }
    // cancel() 会让 read() 以 done 结束，此时内容不完整，必须按超时处理。
    if (controller.signal.aborted) throw new GwsInstallError('network', 'download timed out');
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof GwsInstallError) throw error;
    throw new GwsInstallError('network', controller.signal.aborted ? 'download timed out' : 'download failed');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 以无 shell 方式运行子进程，超时强制结束
 * @param command - 可执行文件
 * @param args - 参数数组
 * @returns 退出码为 0 时完成
 * @throws Error 启动失败、超时或非 0 退出时抛出，message 带 stderr 末尾以便排查；非 0 退出时附带 exitCode
 */
function runProcess(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    // spawn 的 timeout 到期会结束子进程并以 signal 触发 close，避免解压或试运行无限挂起。
    const child = spawn(command, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: PROCESS_TIMEOUT_MS,
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
    child.on('error', (error: Error) => finish(new Error(`${command} failed to start: ${error.message}`)));
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) finish(null);
      else if (signal === 'SIGTERM') finish(new Error(`${command} timed out`));
      else if (signal) finish(new Error(`${command} terminated by ${signal}`));
      else {
        const detail = stderr.trim().slice(-300);
        const message = detail ? `${command} exited with code ${code}: ${detail}` : `${command} exited with code ${code}`;
        finish(Object.assign(new Error(message), { exitCode: code }));
      }
    });
  });
}

/**
 * 解压官方压缩包
 * @description 与官方 install.js 一致：Windows 用 PowerShell Expand-Archive 解 zip，其他平台用 tar。
 * @param archive - 压缩包路径
 * @param dest - 解压目标目录
 * @returns 解压成功时完成
 */
function extract(archive: string, dest: string): Promise<void> {
  if (archive.endsWith('.zip')) {
    const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
    return runProcess('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath ${quote(archive)} -DestinationPath ${quote(dest)} -Force -ErrorAction Stop`,
    ]);
  }
  return runProcess('tar', ['xzf', archive, '-C', dest]);
}

/**
 * 下载、校验并安装 gws 到自管目录
 * @description 先解压到临时目录并试运行 `gws --version`，成功后才替换 <dir>/bin，失败不会破坏已有安装。
 * @param options - 安装目录、fetch 实现与进度回调
 * @returns 安装后的可执行文件路径
 * @throws GwsInstallError 平台不支持、下载失败、校验失败、解压失败、缺少 VC++ 运行库或无法运行时抛出
 */
export async function installGws(options: InstallGwsOptions): Promise<string> {
  const platform = options.platform ?? process.platform;
  const target = GWS_ARTIFACTS[`${platform}-${options.arch ?? process.arch}`];
  if (!target) throw new GwsInstallError('unsupported', `no official gws build for ${platform}-${options.arch ?? process.arch}`);

  const url = `${GWS_RELEASE_BASE}/v${GWS_VERSION}/${target.artifact}`;
  const report = (phase: GwsInstallProgress['phase'], received = 0, total: number | null = null): void => {
    options.onProgress?.({ phase, received, total });
  };

  report('download');
  const archive = await download(options.fetch, url, (received, total) => report('download', received, total));

  report('verify');
  const checksumFile = (await download(options.fetch, `${url}.sha256`)).toString('utf-8');
  const expected = checksumFile.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const actual = createHash('sha256').update(archive).digest('hex');
  if (!/^[0-9a-f]{64}$/.test(expected) || expected !== actual) {
    throw new GwsInstallError('checksum', 'sha256 checksum mismatch');
  }

  report('extract');
  mkdirSync(options.dir, { recursive: true });
  const staging = join(options.dir, `staging-${randomUUID()}`);
  mkdirSync(staging);
  try {
    const archivePath = join(staging, target.artifact);
    writeFileSync(archivePath, archive);
    const unpacked = join(staging, 'bin');
    mkdirSync(unpacked);
    try {
      await extract(archivePath, unpacked);
    } catch (error) {
      throw new GwsInstallError('extract', error instanceof Error ? error.message : 'extract failed');
    }
    const stagedBinary = join(unpacked, target.binary);
    if (!existsSync(stagedBinary)) throw new GwsInstallError('extract', `${target.binary} not found in archive`);
    if (platform !== 'win32') chmodSync(stagedBinary, 0o755);
    try {
      await runProcess(stagedBinary, ['--version']);
    } catch (error) {
      if (platform === 'win32' && (error as { exitCode?: number }).exitCode === WIN_DLL_NOT_FOUND_EXIT_CODE) {
        throw new GwsInstallError('runtime', 'gws.exe needs the Microsoft Visual C++ Redistributable (VCRUNTIME140.dll)');
      }
      throw new GwsInstallError('verify', error instanceof Error ? error.message : 'gws could not run');
    }
    writeFileSync(join(unpacked, '.version'), GWS_VERSION);
    const finalDir = join(options.dir, 'bin');
    const backupDir = join(options.dir, `bin-backup-${randomUUID()}`);
    const hadExisting = existsSync(finalDir);
    if (hadExisting) {
      renameSync(finalDir, backupDir);
    }
    try {
      renameSync(unpacked, finalDir);
    } catch (error) {
      if (hadExisting && existsSync(backupDir) && !existsSync(finalDir)) {
        try {
          renameSync(backupDir, finalDir);
        } catch {
          // 回滚失败时不掩盖原始替换错误。
        }
      }
      throw error;
    }
    if (hadExisting) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // 新版本已就位，忽略旧备份目录清理失败。
      }
    }
    return managedGwsBinaryPath(options.dir, platform);
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // 忽略临时目录清理失败，避免掩盖主流程结果或错误。
    }
  }
}

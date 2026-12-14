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
 * @file gwsInstaller.test.ts
 * @description gws 自动安装测试：下载地址、SHA-256 校验、解压与试运行、各类失败与超时（网络与子进程为 mock，文件系统使用临时目录）
 * @author 鸡哥
 */

import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, type renameSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GWS_VERSION, GwsInstallError, installGws, managedGwsBinaryPath } from '../gwsInstaller';
import type { GwsInstallProgress } from '../../../shared/gwsInstallTypes';

const io = vi.hoisted(() => ({
  spawn: vi.fn(),
  renameSync: vi.fn<typeof renameSync>(),
  actualRenameSync: null as typeof renameSync | null,
}));
vi.mock('child_process', () => ({ spawn: io.spawn }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  io.actualRenameSync = actual.renameSync;
  return {
    ...actual,
    renameSync: (oldPath: Parameters<typeof renameSync>[0], newPath: Parameters<typeof renameSync>[1]) => io.renameSync(oldPath, newPath),
  };
});

const ARCHIVE = Buffer.from('fake gws archive');
const SHA256 = createHash('sha256').update(ARCHIVE).digest('hex');
const WIN_URL = `https://github.com/googleworkspace/cli/releases/download/v${GWS_VERSION}/google-workspace-cli-x86_64-pc-windows-msvc.zip`;

/** 子进程模拟行为：extract 写出可执行文件，code/signal 为退出状态，error 为启动失败 */
interface ProcessBehavior {
  writeBinary?: string;
  code?: number | null;
  signal?: NodeJS.Signals | null;
  stderr?: string;
  error?: Error;
}

let dir: string;
let behaviors: ProcessBehavior[];

/**
 * 构造模拟子进程：异步写出文件、输出 stderr 并退出
 * @param behavior - 本次子进程的行为
 * @param args - spawn 收到的参数，用于找到解压目标目录
 * @returns 带 stderr 的 EventEmitter
 */
function fakeProcess(behavior: ProcessBehavior, args: string[]) {
  const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
  setImmediate(() => {
    if (behavior.error) {
      child.emit('error', behavior.error);
      return;
    }
    if (behavior.writeBinary) {
      const destination = args.includes('-C')
        ? args[args.indexOf('-C') + 1]
        : /-DestinationPath '((?:[^']|'')+)'/.exec(args[args.length - 1])?.[1]?.replace(/''/g, "'") ?? '';
      writeFileSync(join(destination, behavior.writeBinary), 'binary');
    }
    if (behavior.stderr) child.stderr.emit('data', Buffer.from(behavior.stderr));
    child.emit('close', behavior.code ?? (behavior.signal ? null : 0), behavior.signal ?? null);
  });
  return child;
}

/**
 * 构造按 URL 返回内容的 fetch 模拟
 * @param overrides - 指定 URL 的响应
 * @returns fetch 模拟
 */
function fakeFetch(overrides: Record<string, () => Promise<Response>> = {}) {
  return vi.fn((url: string) => {
    if (overrides[url]) return overrides[url]();
    if (url.endsWith('.sha256')) return Promise.resolve(new Response(`${SHA256}  google-workspace-cli.zip\n`));
    return Promise.resolve(new Response(ARCHIVE, { headers: { 'content-length': String(ARCHIVE.length) } }));
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gws-installer-test-'));
  behaviors = [{ writeBinary: 'gws.exe' }, { code: 0 }];
  io.spawn.mockReset().mockImplementation((...[, args]: [string, string[]]) => fakeProcess(behaviors.shift() ?? {}, args));
  io.renameSync.mockReset().mockImplementation((oldPath, newPath) => io.actualRenameSync!(oldPath, newPath));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('installGws', () => {
  it('downloads the official release, verifies it, unpacks it and records the version', async () => {
    const fetch = fakeFetch();
    const progress: GwsInstallProgress[] = [];

    const binary = await installGws({ dir, fetch, onProgress: (p) => progress.push(p), platform: 'win32', arch: 'x64' });

    expect(binary).toBe(managedGwsBinaryPath(dir, 'win32'));
    expect(existsSync(binary)).toBe(true);
    expect(readFileSync(join(dir, 'bin', '.version'), 'utf-8')).toBe(GWS_VERSION);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([WIN_URL, `${WIN_URL}.sha256`]);
    expect(io.spawn.mock.calls[0][0]).toBe('powershell.exe');
    expect((io.spawn.mock.calls[0][1] as string[]).at(-1)).toContain('Expand-Archive -LiteralPath');
    expect(io.spawn.mock.calls[1][1]).toEqual(['--version']);
    expect(progress.map((p) => p.phase)).toEqual(['download', 'download', 'verify', 'extract']);
    expect(progress[1]).toEqual({ phase: 'download', received: ARCHIVE.length, total: ARCHIVE.length });
    expect(readdirSync(dir)).toEqual(['bin']);
  });

  it('uses tar for the Linux archive', async () => {
    behaviors = [{ writeBinary: 'gws' }, { code: 0 }];

    await installGws({ dir, fetch: fakeFetch(), platform: 'linux', arch: 'x64' });

    expect(io.spawn.mock.calls[0][0]).toBe('tar');
    expect((io.spawn.mock.calls[0][1] as string[]).slice(0, 2)).toEqual(['xzf', expect.stringContaining('x86_64-unknown-linux-gnu.tar.gz')]);
    expect(existsSync(managedGwsBinaryPath(dir, 'linux'))).toBe(true);
  });

  it('rejects platforms without an official build before downloading', async () => {
    const fetch = fakeFetch();

    await expect(installGws({ dir, fetch, platform: 'win32', arch: 'arm64' })).rejects.toMatchObject({ code: 'unsupported' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses to install when the checksum does not match', async () => {
    const fetch = fakeFetch({ [`${WIN_URL}.sha256`]: () => Promise.resolve(new Response(`${'0'.repeat(64)}  x.zip`)) });

    await expect(installGws({ dir, fetch, platform: 'win32', arch: 'x64' })).rejects.toMatchObject({ code: 'checksum' });
    expect(io.spawn).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'bin'))).toBe(false);
  });

  it('reports HTTP errors as network failures with the status code', async () => {
    const fetch = fakeFetch({ [WIN_URL]: () => Promise.resolve(new Response('nope', { status: 404 })) });

    await expect(installGws({ dir, fetch, platform: 'win32', arch: 'x64' }))
      .rejects.toEqual(new GwsInstallError('network', 'download failed with HTTP 404'));
  });

  it('reports offline errors as network failures', async () => {
    const fetch = fakeFetch({ [WIN_URL]: () => Promise.reject(new TypeError('fetch failed')) });

    await expect(installGws({ dir, fetch, platform: 'win32', arch: 'x64' })).rejects.toMatchObject({ code: 'network' });
  });

  it('aborts a download that stops sending data instead of hanging', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetch = vi.fn((...[, init]: [string, { signal: AbortSignal }]) => new Promise<Response>((...[, reject]) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));

    const pending = installGws({ dir, fetch, platform: 'win32', arch: 'x64' });
    const assertion = expect(pending).rejects.toEqual(new GwsInstallError('network', 'download timed out'));
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it('times out a response body that stalls and ignores the abort signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
    });
    const fetch = vi.fn(() => Promise.resolve(new Response(body)));

    const pending = installGws({ dir, fetch, platform: 'win32', arch: 'x64' });
    const assertion = expect(pending).rejects.toEqual(new GwsInstallError('network', 'download timed out'));
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it('reports a missing Visual C++ runtime on Windows instead of a generic verify failure', async () => {
    behaviors = [{ writeBinary: 'gws.exe' }, { code: 0xC0000135 }];

    await expect(installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }))
      .rejects.toMatchObject({ code: 'runtime' });
    expect(existsSync(join(dir, 'bin'))).toBe(false);
  });

  it('surfaces the extractor stderr and keeps an existing install when unpacking fails', async () => {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'gws.exe'), 'old');
    behaviors = [{ code: 1, stderr: 'Expand-Archive: archive is corrupt' }];

    const error = await installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'extract' });
    expect((error as Error).message).toContain('archive is corrupt');
    expect(readFileSync(join(dir, 'bin', 'gws.exe'), 'utf-8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['bin']);
  });

  it('fails when the archive does not contain the binary', async () => {
    behaviors = [{ code: 0 }];

    await expect(installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }))
      .rejects.toEqual(new GwsInstallError('extract', 'gws.exe not found in archive'));
  });

  it('fails verification when the unpacked binary cannot run', async () => {
    behaviors = [{ writeBinary: 'gws.exe' }, { code: 3, stderr: 'bad image' }];

    const error = await installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'verify' });
    expect((error as Error).message).toContain('exited with code 3');
    expect(existsSync(join(dir, 'bin'))).toBe(false);
  });

  it('passes a timeout to spawned processes and reports extractor timeout cleanly', async () => {
    behaviors = [{ signal: 'SIGTERM' }];

    const error = await installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }).catch((e: unknown) => e);

    expect(io.spawn.mock.calls[0][2]).toMatchObject({ timeout: 60_000, shell: false, windowsHide: true });
    expect(error).toEqual(new GwsInstallError('extract', 'powershell.exe timed out'));
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reports verify timeout and spawn startup errors with the right error code', async () => {
    behaviors = [{ writeBinary: 'gws.exe' }, { signal: 'SIGTERM' }];

    const verifyError = await installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }).catch((e: unknown) => e);
    expect(verifyError).toMatchObject({ code: 'verify' });
    expect((verifyError as Error).message).toContain('timed out');

    behaviors = [{ error: new Error('spawn powershell.exe ENOENT') }];
    const spawnError = await installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' }).catch((e: unknown) => e);
    expect(spawnError).toEqual(new GwsInstallError('extract', 'powershell.exe failed to start: spawn powershell.exe ENOENT'));
  });

  it('enforces terminating PowerShell errors and escapes apostrophes in paths', async () => {
    const quotedDir = join(dir, "O'Reilly & Co");
    mkdirSync(quotedDir);

    const binary = await installGws({ dir: quotedDir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' });

    expect(existsSync(binary)).toBe(true);
    const command = (io.spawn.mock.calls[0][1] as string[]).at(-1) ?? '';
    expect(command).toContain("$ErrorActionPreference = 'Stop';");
    expect(command).toContain('-ErrorAction Stop');
    expect(command).toContain("O''Reilly & Co");
  });

  it('keeps the existing install intact when backing up bin fails', async () => {
    const existingBin = join(dir, 'bin');
    mkdirSync(existingBin);
    writeFileSync(join(existingBin, 'gws.exe'), 'old');
    io.renameSync.mockImplementationOnce(() => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    });

    await expect(installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' })).rejects.toThrow('EBUSY');
    expect(readFileSync(join(existingBin, 'gws.exe'), 'utf-8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['bin']);
  });

  it('restores the backed-up bin directory if moving staging into place fails', async () => {
    const existingBin = join(dir, 'bin');
    mkdirSync(existingBin);
    writeFileSync(join(existingBin, 'gws.exe'), 'old');
    let calls = 0;
    io.renameSync.mockImplementation((oldPath, newPath) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      io.actualRenameSync!(oldPath, newPath);
    });

    await expect(installGws({ dir, fetch: fakeFetch(), platform: 'win32', arch: 'x64' })).rejects.toThrow('EPERM');
    expect(readFileSync(join(existingBin, 'gws.exe'), 'utf-8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['bin']);
  });
});

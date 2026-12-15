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
 * @file GoogleSettingsSection.tsx
 * @description 设置页面 - Google 账号区块：登录状态卡片（未找到 gws 时自动安装）、Gmail 新邮件提醒与 Google 日历同步
 * @author 鸡哥
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GWS_INSTALL_PROGRESS_CHANNEL } from '../../../../../../../../shared/gwsInstallTypes';
import { GoogleCalendarSyncCard } from '../app/components/GoogleCalendarSyncCard';
import { GmailReminderCard } from '../mail/GmailReminderCard';
import type { ReactElement } from 'react';
import type { GwsInstallErrorCode, GwsInstallProgress } from '../../../../../../../../shared/gwsInstallTypes';

/** Google 登录状态：checking 为检测中，其余为检测结果 */
type GoogleLoginStatus = 'checking' | 'loggedIn' | 'notLoggedIn' | 'missing' | 'error';

/** gws 自动安装状态：idle 未在安装；running 安装中（progress 为最近一次进度）；failed 安装失败 */
type GwsInstallState =
  | { state: 'idle' }
  | { state: 'running'; progress: GwsInstallProgress | null }
  | { state: 'failed'; code: GwsInstallErrorCode; detail: string };

/** 安装失败类别到文案键的映射 */
const INSTALL_ERROR_KEYS: Record<GwsInstallErrorCode, string> = {
  unsupported: 'settings.google.install.failed.unsupported',
  network: 'settings.google.install.failed.network',
  checksum: 'settings.google.install.failed.checksum',
  extract: 'settings.google.install.failed.extract',
  runtime: 'settings.google.install.failed.runtime',
  verify: 'settings.google.install.failed.verify',
  unknown: 'settings.google.install.failed.unknown',
};

/**
 * 渲染 Google 账号设置区块
 * @description 登录由 gws 完成，eIsland 不保存任何凭据；状态通过 gcalStatus 查询。
 * 未找到 gws 时自动从官方 Release 安装一次，失败后显示原因与重试按钮，不会自动循环重试。
 * @returns 设置区块元素
 */
export function GoogleSettingsSection(): ReactElement {
  const { t } = useTranslation();
  const [status, setStatus] = useState<GoogleLoginStatus>('checking');
  const [loginResult, setLoginResult] = useState<'opened' | 'missing' | 'unsupported' | null>(null);
  const [clientConfigured, setClientConfigured] = useState(true);
  const [install, setInstall] = useState<GwsInstallState>({ state: 'idle' });
  /** 每次安装成功后递增，用作下方卡片的 key，让它们重新检测 gws */
  const [installCount, setInstallCount] = useState(0);
  /** 本次打开设置页是否已自动尝试过安装，避免失败后反复下载 */
  const autoInstallTriedRef = useRef(false);
  /** 组件是否仍处于挂载状态，防止异步回调在卸载后写入状态 */
  const mountedRef = useRef(true);
  /** 状态检查请求序号，丢弃乱序返回 */
  const statusRequestIdRef = useRef(0);
  /** 本地安装中标记，防止并发触发 */
  const installingRef = useRef(false);
  /** 最近一次收到的安装进度，用于切换页签重挂载时同步显示 */
  const latestProgressRef = useRef<GwsInstallProgress | null>(null);

  const statusText: Record<GoogleLoginStatus, string> = {
    checking: t('settings.google.status.checking', { defaultValue: '检查中…' }),
    loggedIn: t('settings.google.status.loggedIn', { defaultValue: '已登录 Google' }),
    notLoggedIn: t('settings.google.status.notLoggedIn', { defaultValue: '未登录 Google，请点击「登录 Google」' }),
    missing: t('settings.google.status.missing', { defaultValue: '未找到 gws 命令行工具' }),
    error: t('settings.google.status.error', { defaultValue: '检查登录状态失败，请稍后重试' }),
  };

  /** 重新查询 gws 可用性与登录状态 */
  const checkStatus = useCallback((): void => {
    const requestId = statusRequestIdRef.current + 1;
    statusRequestIdRef.current = requestId;
    setStatus('checking');
    const run = async (): Promise<void> => {
      try {
        const result = await window.api.gcalStatus();
        if (!mountedRef.current || statusRequestIdRef.current !== requestId) return;
        setClientConfigured(!result.ok || result.data.clientConfigured !== false);
        if (!result.ok) setStatus('error');
        else if (!result.data.available) setStatus('missing');
        else {
          setStatus(result.data.loggedIn ? 'loggedIn' : 'notLoggedIn');
          if (!installingRef.current) {
            latestProgressRef.current = null;
            setInstall((current) => (current.state === 'idle' ? current : { state: 'idle' }));
          }
        }
      } catch {
        if (!mountedRef.current || statusRequestIdRef.current !== requestId) return;
        setStatus('error');
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 查询异常已在 run 内捕获并写入错误态
    run();
  }, []);

  /**
   * 下载并安装 gws；成功后重新检查状态，失败时保留原因供重试
   * @param initialProgress - 已收到的进度，用于加入进行中的安装时立即显示
   * @param force - 用户主动操作时为 true；自动触发时复用后台安装的结果或冷却期内的失败
   */
  const startInstall = useCallback((initialProgress: GwsInstallProgress | null = null, force = false): void => {
    if (installingRef.current) return;
    installingRef.current = true;
    latestProgressRef.current = initialProgress;
    const run = async (): Promise<void> => {
      setInstall({ state: 'running', progress: initialProgress });
      try {
        const result = await window.api.googleInstallGws(force);
        if (!mountedRef.current) return;
        if (!result.ok) {
          setInstall({ state: 'failed', code: result.code, detail: result.detail });
          return;
        }
      } catch {
        if (mountedRef.current) setInstall({ state: 'failed', code: 'unknown', detail: '' });
        return;
      } finally {
        installingRef.current = false;
        latestProgressRef.current = null;
      }
      setInstall({ state: 'idle' });
      setLoginResult(null);
      setInstallCount((count) => count + 1);
      checkStatus();
    };
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 安装异常已在 run 内捕获并写入失败态
    run();
  }, [checkStatus]);

  /** 打开登录终端；若未找到 gws 则触发安装 */
  const handleLogin = useCallback((): void => {
    const run = async (): Promise<void> => {
      try {
        const result = await window.api.googleOpenLogin();
        if (!mountedRef.current) return;
        setLoginResult(result);
        if (result === 'missing') startInstall(latestProgressRef.current, true);
      } catch {
        if (mountedRef.current) setStatus('error');
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 登录调用异常已在 run 内捕获
    run();
  }, [startInstall]);

  /** 手动重试安装 gws（避免把按钮点击事件传入 startInstall），跳过自动安装失败后的冷却 */
  const handleRetryInstall = useCallback((): void => {
    startInstall(null, true);
  }, [startInstall]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    const unsubscribe = window.api.onSettingsChanged((channel, value) => {
      if (channel !== GWS_INSTALL_PROGRESS_CHANNEL || !mountedRef.current) return;
      const progress = value as GwsInstallProgress;
      latestProgressRef.current = progress;
      setInstall((current) => (current.state === 'running' ? { progress, state: 'running' } : current));
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (status !== 'missing' || autoInstallTriedRef.current) return;
    autoInstallTriedRef.current = true;
    startInstall(latestProgressRef.current);
  }, [status, startInstall]);

  /**
   * 生成安装进度文案
   * @param progress - 最近一次进度，尚未收到时为 null
   * @returns 进度文案
   */
  const progressText = (progress: GwsInstallProgress | null): string => {
    if (progress?.phase === 'verify') return t('settings.google.install.verifying', { defaultValue: '正在校验文件完整性…' });
    if (progress?.phase === 'extract') return t('settings.google.install.extracting', { defaultValue: '正在安装…' });
    if (progress?.total) {
      const percent = Math.min(100, Math.floor((progress.received / progress.total) * 100));
      return t('settings.google.install.downloadingPercent', { percent, defaultValue: '正在下载 Google Workspace CLI…{{percent}}%' });
    }
    return t('settings.google.install.downloading', { defaultValue: '正在下载 Google Workspace CLI…' });
  };

  return (
    <div className="max-expand-settings-section">
      <div className="max-expand-settings-title settings-app-title-line">
        <span>{t('settings.labels.google', { defaultValue: 'Google 账号' })}</span>
      </div>

      <div className="settings-app-page-main">
        <div className="settings-cards">
          <div className="settings-card">
            <div className="settings-card-header">
              <div className="settings-card-title">{t('settings.google.title', { defaultValue: 'Google 账号' })}</div>
              <div className="settings-card-subtitle">{t('settings.google.hint', { defaultValue: 'eIsland 使用 Google Workspace CLI（gws）的登录状态访问 Google 服务，不保存任何凭据。' })}</div>
            </div>
            <div className="settings-card-inline-row">
              <button
                type="button"
                className="settings-user-secondary-btn"
                disabled={install.state === 'running'}
                onClick={handleLogin}
              >
                {t('settings.google.login', { defaultValue: '登录 Google' })}
              </button>
              <button
                type="button"
                className="settings-user-secondary-btn"
                disabled={status === 'checking'}
                onClick={checkStatus}
              >
                {t('settings.google.recheck', { defaultValue: '重新检查' })}
              </button>
            </div>
            {loginResult === 'unsupported' && (
              <div className="settings-field-hint">{t('settings.google.loginUnsupported', { defaultValue: '当前系统请在终端执行 gws auth login 登录。' })}</div>
            )}
            <div className="settings-field-hint">{statusText[status]}</div>
            {status === 'notLoggedIn' && !clientConfigured && (
              <div className="settings-field-hint">{t('settings.google.clientMissing', { defaultValue: 'gws 尚未配置 OAuth 客户端，登录会失败。请把另一台电脑的 ~/.config/gws/client_secret.json 复制到本机相同位置，或执行 gws auth setup。' })}</div>
            )}
            {install.state === 'running' && (
              <div className="settings-field-hint" role="status">{progressText(install.progress)}</div>
            )}
            {install.state === 'failed' && (
              <div className="settings-card-inline-row" role="alert">
                <span className="settings-field-hint">
                  {t(INSTALL_ERROR_KEYS[install.code])}
                  {install.detail ? ` (${install.detail})` : ''}
                </span>
                <button type="button" className="settings-user-secondary-btn" onClick={handleRetryInstall}>
                  {t('settings.google.install.retry', { defaultValue: '重试' })}
                </button>
              </div>
            )}
          </div>

          <GmailReminderCard key={`gmail-${installCount}`} />
          <GoogleCalendarSyncCard key={`gcal-${installCount}`} />
        </div>
      </div>
    </div>
  );
}

import { ipcMain, app, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { ConfigManager } from './config';
import type { Scheduler } from './scheduler';
import type { AppConfig, ConcurrencyTestConfig, Provider, ProviderConfig, ProviderTypeConfig, WindowPinMode } from '../shared/types';
import type { ZaiUsageStats } from '../shared/types';
import { ConcurrencyTestEngine } from './concurrency-test';
import { ZaiProvider } from '../providers/zai';
import { DeepSeekProvider } from '../providers/deepseek';
import { MiMoProvider } from '../providers/mimo';
import { StepFunProvider } from '../providers/stepfun';
import { getAvailableProviderKeys, PROVIDER_CLASSES, type ProviderType } from './loader';
import { buildUsageData } from './data-transform';
import { isSafeExternalUrl } from './utils/security';
import buildConfig from '../../app.build';
import {
  showPopupWindow,
  getPopupWindow,
  setWindowPinMode,
  getPopupMode,
  getPinMode,
  notifyHoverState,
  destroyPopupWindow,
} from './popup-manager';
import { deepseekWebLogin, deepseekWebLogout } from './deepseek-auth';
import { mimoWebLogin, mimoWebLogout } from './mimo-auth';
import { qoderWebLogin, qoderWebLogout, qoderParseManual } from './qoder-auth';
import { stepfunWebLogin, stepfunWebLogout } from './stepfun-auth';
import { qwenWebLogin, qwenWebLogout } from './qwen-auth';
import { commandcodeWebLogin, commandcodeWebLogout } from './commandcode-auth';
import { checkForUpdate, downloadUpdate, getUpdateStatus } from './update-manager';
import { getZaiPricing } from './pricing-store';
import { maskApiKey } from '../shared/mask';
import { isStoreBuild } from './channel';

let _getConfigManager: () => ConfigManager | null = () => null;
let _getScheduler: () => Scheduler | null = () => null;

export function setIpcHandlersDeps(deps: {
  getConfigManager: () => ConfigManager | null;
  getScheduler: () => Scheduler | null;
}): void {
  _getConfigManager = deps.getConfigManager;
  _getScheduler = deps.getScheduler;
}

/**
 * 配置下发 renderer 前统一脱敏：
 * apiKey 只传前4后4、webToken 只传布尔存在性，明文凭证不越过 IPC 边界
 */
function sanitizeConfigForRenderer<T extends AppConfig>(config: T): T {
  const sanitized = JSON.parse(JSON.stringify(config)) as T;
  for (const provider of Object.values(sanitized.providers)) {
    const accounts = (provider as any).accounts;
    if (!Array.isArray(accounts)) continue;
    for (const account of accounts) {
      account.apiKey = maskApiKey(account.apiKey ?? '');
      (account as any).hasWebToken = !!(account as any).webToken;
      delete (account as any).webToken;
      delete (account as any).webUserAgent;
    }
  }
  return sanitized;
}

/**
 * 设置 IPC 通信处理器
 */
export function setupIpcHandlers(): void {
  // 监听 renderer 的鼠标悬浮状态
  ipcMain.on('popup-hover-state', (_, hovering: boolean) => {
    notifyHoverState(hovering);
  });

  // 渲染进程准备好后显示弹窗
  ipcMain.on('show-popup', () => {
    showPopupWindow('pinned');
  });

  // 窗口固定状态切换（三态：不固定 / 固定置顶 / 固定不置顶）
  ipcMain.on('set-window-pinned', (_, mode: WindowPinMode) => {
    if (mode !== 'unpinned' && getPopupMode() === 'hover') {
      showPopupWindow('pinned');
    }
    setWindowPinMode(mode);
    getPopupWindow()?.webContents.send('window-pinned-state', mode);
  });

  // 获取当前窗口固定状态（视图切换导致 renderer 重挂载后同步按钮显示）
  ipcMain.handle('get-window-pinned', () => {
    return getPinMode();
  });

  // 获取当前用量数据
  ipcMain.handle('get-usage-data', () => {
    return buildUsageData();
  });

  // 手动刷新
  ipcMain.handle('refresh-usage', async () => {
    const scheduler = _getScheduler();
    if (!scheduler) return null;
    await scheduler.refresh();
    return buildUsageData();
  });

  // 获取配置（脱敏：apiKey 只传前4后4，webToken 只传布尔值）
  ipcMain.handle('get-config', () => {
    const config = _getConfigManager()?.getConfig();
    if (!config) return null;
    return { ...sanitizeConfigForRenderer(config), isPackaged: app.isPackaged, updateStatus: getUpdateStatus() };
  });

  // 获取可用的 provider 列表（编译时配置）
  ipcMain.handle('get-available-providers', () => {
    return getAvailableProviderKeys();
  });

  // 获取当前生效的智谱定价表（远程 GitHub raw 优先，内置兜底）
  ipcMain.handle('get-zai-pricing', () => {
    return getZaiPricing();
  });

  // 更新配置（仅回传成功状态，配置数据一律走脱敏后的 get-config，明文凭证不下发 renderer）
  ipcMain.handle('update-config', async (_, updates) => {
    const configManager = _getConfigManager();
    if (!configManager) return { success: false };
    await configManager.updateConfig(updates);
    return { success: true };
  });

  // 获取应用版本号
  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  // 获取构建信息（版本号 + 是否商店版）
  ipcMain.handle('get-build-info', () => {
    return { version: app.getVersion(), storeBuild: isStoreBuild() };
  });

  // 检查更新
  ipcMain.handle('check-for-update', async () => {
    await checkForUpdate();
  });

  // 下载更新
  ipcMain.handle('download-update', async () => {
    await downloadUpdate();
  });

  // 重启并安装更新
  ipcMain.handle('quit-and-install', () => {
    if (isStoreBuild()) return;
    destroyPopupWindow();
    autoUpdater.quitAndInstall();
  });

  // 用系统浏览器打开链接
  ipcMain.handle('open-external', async (_, url: string) => {
    // 白名单外的链接静默拒绝，防止渲染层被注入后打开任意协议/域名
    if (!isSafeExternalUrl(url)) {
      if (process.env.CQB_DEV === '1') {
        console.log('[IPC] open-external rejected:', url);
      }
      return;
    }
    await shell.openExternal(url);
  });

  // 并发测试：启动
  ipcMain.handle('concurrency-test-start', async (_, config: ConcurrencyTestConfig) => {
    const cfg = _getConfigManager()?.getConfig();
    if (!cfg) throw new Error('Config not loaded');

    const providerConfig = cfg.providers[config.providerKey] as ProviderTypeConfig | undefined;
    const account = providerConfig?.accounts?.find(a => a.enabled && a.apiKey?.trim());
    if (!account?.apiKey) throw new Error('No API key configured');

    return ConcurrencyTestEngine.run(config, account.apiKey, (info) => {
      const popup = getPopupWindow();
      if (popup && !popup.isDestroyed()) {
        popup.webContents.send('concurrency-test-progress', info);
      }
    }, (info) => {
      const popup = getPopupWindow();
      if (popup && !popup.isDestroyed()) {
        popup.webContents.send('concurrency-test-stream', info);
      }
    }, (info) => {
      const popup = getPopupWindow();
      if (popup && !popup.isDestroyed()) {
        popup.webContents.send('concurrency-test-first-content', info);
      }
    });
  });

  // 并发测试：获取历史记录
  ipcMain.handle('concurrency-test-history', async (_, providerKey: string) => {
    return ConcurrencyTestEngine.loadHistory(providerKey);
  });

  // 并发测试：删除历史记录
  ipcMain.handle('concurrency-test-delete', async (_, providerKey: string, id: string) => {
    await ConcurrencyTestEngine.deleteResult(providerKey, id);
  });

  // DeepSeek 网页登录
  ipcMain.handle('deepseek-web-login', async (_, accountId: string) => {
    return await deepseekWebLogin(accountId);
  });

  // DeepSeek 网页登出
  ipcMain.handle('deepseek-web-logout', async (_, accountId: string) => {
    await deepseekWebLogout(accountId);
  });

  // DeepSeek 按月获取模型历史数据
  ipcMain.handle('deepseek-fetch-month-usage', async (_, accountId: string, year: number, month: number) => {
    const scheduler = _getScheduler() as any;
    const loaded = scheduler?.providers as import('./loader').LoadedProvider[] | undefined;
    const empty = { tokens: [], costs: [], toolCalls: [] };
    if (!loaded) return empty;
    const provider = loaded.find((p: any) => p.accountId === accountId && p.instance instanceof DeepSeekProvider);
    if (!provider) return empty;
    try {
      return await (provider.instance as DeepSeekProvider).fetchMonthModelHistory(provider.config, month, year);
    } catch (e) {
      console.warn('[DeepSeek] Failed to fetch month usage:', e);
      return empty;
    }
  });

  // MiMo 网页登录
  ipcMain.handle('mimo-web-login', async (_, accountId: string) => {
    return await mimoWebLogin(accountId);
  });

  // MiMo 网页登出
  ipcMain.handle('mimo-web-logout', async (_, accountId: string) => {
    await mimoWebLogout(accountId);
  });

  // MiMo 按月获取模型历史数据
  ipcMain.handle('mimo-fetch-month-usage', async (_, accountId: string, year: number, month: number) => {
    const scheduler = _getScheduler() as any;
    const loaded = scheduler?.providers as import('./loader').LoadedProvider[] | undefined;
    if (!loaded) return [];
    const provider = loaded.find((p: any) => p.accountId === accountId && p.instance instanceof MiMoProvider);
    if (!provider) return [];
    try {
      return await (provider.instance as MiMoProvider).fetchMonthModelHistory(provider.config, month, year);
    } catch (e) {
      console.warn('[MiMo] Failed to fetch month usage:', e);
      return [];
    }
  });

  // Qoder 网页登录
  ipcMain.handle('qoder-web-login', async (_, accountId: string, site: string) => {
    return await qoderWebLogin(accountId, site === 'china' ? 'china' : 'international');
  });

  // Qoder 网页登出
  ipcMain.handle('qoder-web-logout', async (_, accountId: string) => {
    await qoderWebLogout(accountId);
  });

  // Qoder 手动粘贴内容解析（设置页即时校验）
  ipcMain.handle('qoder-parse-manual', async (_, text: string) => {
    return qoderParseManual(text ?? '');
  });

  // StepFun 网页登录
  ipcMain.handle('stepfun-web-login', async (_, accountId: string, region: string) => {
    return await stepfunWebLogin(accountId, region === 'global' ? 'global' : 'cn');
  });

  // StepFun 网页登出
  ipcMain.handle('stepfun-web-logout', async (_, accountId: string) => {
    await stepfunWebLogout(accountId);
  });

  // 千问 / 百炼 Token Plan 网页登录（控制台 console-login 回传 access token）
  ipcMain.handle('qwen-web-login', async (_, accountId: string, region: string) => {
    return await qwenWebLogin(accountId, region === 'global' ? 'global' : 'cn');
  });

  // 千问网页登出
  ipcMain.handle('qwen-web-logout', async (_, accountId: string) => {
    await qwenWebLogout(accountId);
  });

  // Command Code 网页登录
  ipcMain.handle('commandcode-web-login', async (_, accountId: string) => commandcodeWebLogin(accountId));

  // Command Code 网页登出
  ipcMain.handle('commandcode-web-logout', async (_, accountId: string) => {
    await commandcodeWebLogout(accountId);
  });

  // StepFun 按需获取 7/30 天模型用量历史（带日级缓存）
  ipcMain.handle('stepfun-fetch-usage-history', async (_, accountId: string, days: number) => {
    const scheduler = _getScheduler() as any;
    const loaded = scheduler?.providers as import('./loader').LoadedProvider[] | undefined;
    if (!loaded) return [];
    const provider = loaded.find((p: any) => p.accountId === accountId && p.instance instanceof StepFunProvider);
    if (!provider) return [];
    try {
      return await (provider.instance as StepFunProvider).fetchModelHistory(provider.config, days === 30 ? 30 : 7);
    } catch (e) {
      console.warn('[StepFun] Failed to fetch usage history:', e);
      return [];
    }
  });

  // 智谱每日用量历史（用量统计页按需加载，避免每次定时刷新都拉一年数据）
  ipcMain.handle('zai-fetch-usage-stats', async (_, accountId: string): Promise<ZaiUsageStats> => {
    const empty: ZaiUsageStats = { summary: null, series: [] };
    const scheduler = _getScheduler() as any;
    const loaded = scheduler?.providers as import('./loader').LoadedProvider[] | undefined;
    if (!loaded) return empty;
    const provider = loaded.find((p: any) => p.accountId === accountId && p.instance instanceof ZaiProvider);
    if (!provider) return empty;
    try {
      return await (provider.instance as ZaiProvider).fetchUsageActivity(provider.config);
    } catch (e) {
      console.warn('[Zai] Failed to fetch usage stats:', e);
      return { ...empty, error: e instanceof Error ? e.message : String(e) };
    }
  });

  /**
   * 测试 provider 连接：临时实例化 provider 调一次真实 fetchUsage
   * 入参：{ providerKey, accountId?, apiKey?, authMode?, webToken?, webUserAgent? }
   *  - apiKey 优先（支持测试输入框里未保存的新 key）
   *  - 否则按 accountId 从 ConfigManager 读取已保存凭证
   * 返回：{ ok, error?, latencyMs, sample? }
   */
  ipcMain.handle('test-provider-connection', async (_, params: {
    providerKey: string;
    accountId?: string;
    apiKey?: string;
    authMode?: 'apikey' | 'weblogin';
    webToken?: string;
    webUserAgent?: string;
    qoderCookieSource?: 'session' | 'manual';
    qoderSite?: 'international' | 'china';
    stepfunCookieSource?: 'session' | 'manual';
    region?: 'cn' | 'global';
  }): Promise<{ ok: boolean; error?: string; latencyMs: number; sample?: { used: number; total: number; level: string } }> => {
    const start = Date.now();
    const ProviderClass = PROVIDER_CLASSES[params.providerKey as ProviderType];
    if (!ProviderClass) {
      return { ok: false, error: `Unknown provider: ${params.providerKey}`, latencyMs: 0 };
    }

    const buildEntry = buildConfig.providers.find((p: typeof buildConfig.providers[number]) => p.key === params.providerKey);

    // 解析最终使用的凭证：入参优先，缺省回退到已保存配置
    let apiKey = params.apiKey || '';
    let webToken = params.webToken;
    let webUserAgent = params.webUserAgent;
    let qoderCookieSource = params.qoderCookieSource;
    let qoderSite = params.qoderSite;
    let stepfunCookieSource = params.stepfunCookieSource;
    let region = params.region;
    if (params.accountId) {
      const cfg = _getConfigManager()?.getConfig();
      const providerCfg = cfg?.providers?.[params.providerKey] as ProviderTypeConfig | undefined;
      const account = providerCfg?.accounts?.find(a => a.id === params.accountId);
      if (account) {
        if (!apiKey) apiKey = account.apiKey || '';
        // webToken 入参优先（Qoder 手动模式可测粘贴框里未保存的新捕获），缺省回退已保存值
        if (!webToken) webToken = account.webToken;
        if (!webUserAgent) webUserAgent = account.webUserAgent;
        if (!qoderCookieSource) qoderCookieSource = (account as any).qoderCookieSource;
        if (!qoderSite) qoderSite = (account as any).qoderSite;
        if (!stepfunCookieSource) stepfunCookieSource = (account as any).stepfunCookieSource;
        if (!region) region = account.region;
      }
    }

    // 海外站账户使用 overseasBaseUrl（智谱/阶跃国内与海外站域名不同）
    const baseUrl = region === 'global' && buildEntry?.overseasBaseUrl
      ? buildEntry.overseasBaseUrl
      : buildEntry?.baseUrl || '';

    const config: ProviderConfig = {
      enabled: true,
      apiKey,
      _baseUrl: baseUrl,
      authMode: params.authMode || 'apikey',
      webToken,
      webUserAgent,
      accountId: params.accountId,
      qoderCookieSource,
      qoderSite,
      stepfunCookieSource,
      region,
    };

    try {
      const instance: Provider = new ProviderClass();
      // 8s 超时：网络卡死时不让按钮永远转圈
      let timeoutHandle: NodeJS.Timeout | undefined;
      const result = await Promise.race([
        instance.fetchUsage(config),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error('连接超时（8s）')), 8000);
        }),
      ]).finally(() => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        sample: {
          used: result.used,
          total: result.total,
          level: result.level || '',
        },
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 剥掉 [Provider] 前缀，只保留面向用户的错误文案
      const cleanMsg = msg.replace(/^\[[\w-]+\]\s*/, '');
      return { ok: false, error: cleanMsg, latencyMs: Date.now() - start };
    }
  });

}

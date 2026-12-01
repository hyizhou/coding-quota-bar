import type { AccountConfig, Provider, ProviderConfig, ProviderTypeConfig } from '../shared/types';
import { ZaiProvider } from '../providers/zai';
import { MiniMaxProvider } from '../providers/minimax';
import { KimiProvider } from '../providers/kimi';
import { CommandCodeProvider } from '../providers/commandcode';
import { DeepSeekProvider } from '../providers/deepseek';
import { MiMoProvider } from '../providers/mimo';
import { OpenCodeGoProvider } from '../providers/opencode-go';
import { CodexProvider } from '../providers/codex';
import { OpenRouterProvider } from '../providers/openrouter';
import { QoderProvider } from '../providers/qoder';
import { StepFunProvider } from '../providers/stepfun';
import { QwenProvider } from '../providers/qwen';
import buildConfig from '../../app.build';

/**
 * Provider 类映射
 * 同时供 ipc-handlers（测试连接）临时实例化使用，避免重复维护一份映射
 */
export const PROVIDER_CLASSES = {
  zhipu: ZaiProvider,
  minimax: MiniMaxProvider,
  kimi: KimiProvider,
  commandcode: CommandCodeProvider,
  deepseek: DeepSeekProvider,
  mimo: MiMoProvider,
  'opencode-go': OpenCodeGoProvider,
  codex: CodexProvider,
  openrouter: OpenRouterProvider,
  qoder: QoderProvider,
  stepfun: StepFunProvider,
  qwen: QwenProvider,
} as const;

/**
 * Provider 类型
 */
export type ProviderType = keyof typeof PROVIDER_CLASSES;

/**
 * 判断账户是否会被加载：已启用且具备当前认证模式所需凭证
 * 供 loader 与 UI 快照（data-transform）共用，保证两处的「可加载账户」判定永远一致
 */
export function isAccountLoadable(type: string, account: AccountConfig): boolean {
  if (!account.enabled) {
    return false;
  }
  // 按认证模式检查必要凭证（OpenCode Go 走官方 API，无论旧账户是什么模式都需要 API Key）
  const authMode = account.authMode || 'apikey';
  if ((authMode === 'apikey' || type === 'opencode-go') && !account.apiKey?.trim()) {
    return false;
  }
  // MiMo/Qoder/StepFun/Command Code 使用 Cookie 认证（session 模式无 webToken），Codex 读取本地 auth 文件
  if (authMode === 'weblogin' && type !== 'mimo' && type !== 'codex' && type !== 'qoder' && type !== 'stepfun' && type !== 'commandcode' && !account.webToken?.trim()) {
    return false;
  }
  return true;
}

/**
 * 已加载的 Provider 实例（每个账户一个）
 */
export interface LoadedProvider {
  type: ProviderType;
  accountId: string;   // 稳定账户 ID（如 "a3f1b2c4"）
  instance: Provider;
  config: ProviderConfig;
}

/**
 * 从编译时配置获取可用的 provider key 列表
 */
export function getAvailableProviderKeys(): string[] {
  return buildConfig.providers
    .filter(p => p.available)
    .map(p => p.key);
}

/**
 * Provider 加载器
 * 根据配置加载启用的 Provider（仅限编译时标记为 available 的）
 */
export class ProviderLoader {
  /**
   * 根据配置加载所有启用的 Provider（支持多账户）
   */
  static loadProviders(providerConfigs: Record<string, ProviderTypeConfig>): LoadedProvider[] {
    const availableKeys = new Set(getAvailableProviderKeys());
    const loaded: LoadedProvider[] = [];

    for (const [rawType, providerConfig] of Object.entries(providerConfigs)) {
      // 旧版配置使用 opencodego 作为配置键，这里统一映射到 opencode-go
      const type = rawType === 'opencodego' ? 'opencode-go' : rawType;
      // 编译时未标记为 available 的直接跳过
      if (!availableKeys.has(type)) {
        continue;
      }

      // 检查 Provider 类是否存在
      const ProviderClass = PROVIDER_CLASSES[type as ProviderType];
      if (!ProviderClass) {
        console.warn(`[Loader] Unknown provider type: ${type}`);
        continue;
      }

      const buildEntry = buildConfig.providers.find(p => p.key === type);

      // 遍历该 provider 下的所有账户
      for (const account of providerConfig.accounts) {
        if (!isAccountLoadable(type, account)) {
          continue;
        }
        // 构造 Provider 配置所需的认证模式
        const authMode = account.authMode || 'apikey';
        // 海外站账户使用 overseasBaseUrl（智谱/阶跃国内与海外账号互不相通）
        const baseUrl = account.region === 'global' && buildEntry?.overseasBaseUrl
          ? buildEntry.overseasBaseUrl
          : buildEntry?.baseUrl || '';

        try {
          const instance = new ProviderClass();
          loaded.push({
            type: type as ProviderType,
            accountId: account.id,
            instance,
            config: {
              enabled: true,
              apiKey: account.apiKey,
              _baseUrl: baseUrl,
              authMode,
              webToken: account.webToken,
              webUserAgent: account.webUserAgent,
              accountId: account.id,
              ...(account.qoderCookieSource ? { qoderCookieSource: account.qoderCookieSource } : {}),
              ...(account.qoderSite ? { qoderSite: account.qoderSite } : {}),
              ...(account.stepfunCookieSource ? { stepfunCookieSource: account.stepfunCookieSource } : {}),
              ...(account.region ? { region: account.region } : {}),
              ...(account.budget != null ? { budget: account.budget } : {}),
            },
          });
          console.log(`[Loader] Loaded provider: ${instance.name} (${account.label || account.id})`);
        } catch (error) {
          console.error(`[Loader] Failed to load provider ${type}:`, error);
        }
      }
    }

    return loaded;
  }

  /**
   * 重新加载 Provider（配置更新时调用）
   */
  static reloadProviders(
    currentProviders: LoadedProvider[],
    newConfigs: Record<string, ProviderTypeConfig>,
  ): LoadedProvider[] {
    return this.loadProviders(newConfigs);
  }
}

/**
 * Command Code 网页认证：弹窗登录（Cookie 认证，persist:commandcode-{accountId} 持久化）与登出。
 * 登录可能跳转 GitHub / Google 等 SSO，因此不限制站外导航，任意 http(s) 新窗口保留在应用内；
 * 登录状态由 billing credits 接口返回 2xx 判定，通用流程实现在 web-login-flow.ts。
 */
import type { BrowserWindow } from 'electron';
import { createWebLoginFlow, type WebLoginFlowDeps } from './web-login-flow';
import { isSafeHttpUrl } from './utils/security';

const STUDIO_URL = 'https://commandcode.ai/studio';

let deps: WebLoginFlowDeps = {
  getConfigManager: () => null,
  getPopupWindow: () => null,
};

export function setCommandcodeAuthDeps(next: WebLoginFlowDeps): void {
  deps = next;
}

/** 通过页面内 fetch 检测登录状态：credits 接口 2xx 即会话有效 */
async function checkLoginInPage(win: BrowserWindow): Promise<boolean> {
  try {
    const result = await win.webContents.executeJavaScript(`
      fetch('https://api.commandcode.ai/internal/billing/credits', {
        credentials: 'include',
        headers: { 'Accept': 'application/json, text/plain, */*' }
      }).then(r => r.ok).catch(() => false)
    `);
    return !!result;
  } catch {
    return false;
  }
}

/** 仅允许 Command Code 及其子域：精确 hostname 判断可避免伪造前缀域名通过白名单 */
function isCommandcodeUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase();
    return url.protocol === 'https:' &&
      (hostname === 'commandcode.ai' || hostname.endsWith('.commandcode.ai'));
  } catch {
    return false;
  }
}

const flow = createWebLoginFlow({
  providerKey: 'commandcode',
  windowTitle: 'Command Code Login',
  getLoginUrl: () => STUDIO_URL,
  isOnSite: isCommandcodeUrl,
  // SSO 域名无法预先枚举，不限制导航，仅让安全网页链接保留在应用内
  blockForeignNavigation: false,
  allowInAppOpen: isSafeHttpUrl,
  checkLoginInPage,
  buildLoginPatch: () => ({
    authMode: 'weblogin',
    commandcodeLoggedIn: true,
  }),
  logoutPatch: { commandcodeLoggedIn: false },
  successChannel: 'commandcode-web-login-success',
  getDeps: () => deps,
});

/** Command Code 网页登录：打开时已登录则进入浏览模式（仅同步登录状态、保留窗口） */
export function commandcodeWebLogin(accountId: string): Promise<{ success: boolean; error?: string }> {
  return flow.login(accountId);
}

/** Command Code 网页登出：清除登录状态与 session partition 数据 */
export function commandcodeWebLogout(accountId: string): Promise<void> {
  return flow.logout(accountId);
}

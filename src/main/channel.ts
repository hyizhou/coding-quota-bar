/**
 * 发行渠道识别与数据隔离：区分 GitHub（NSIS）版与微软商店（MSIX）版
 * - 商店版更新由微软商店托管，应用内不提供任何更新入口与开机自启能力
 * - 商店版 userData 重定向到包专属目录，与 NSIS 版完全分离，卸载随包清除
 */
import { app } from 'electron';
import * as path from 'node:path';

/**
 * 是否为微软商店（MSIX）版本
 * process.windowsStore 由 Electron 在打包身份下自动置 true；
 * CQB_STORE=1 供开发模式模拟商店版行为
 */
export function isStoreBuild(): boolean {
  return process.windowsStore === true || process.env.CQB_STORE === '1';
}

/**
 * 安装器（electron-builder NSIS）写入开始菜单快捷方式的 AppUserModelID，
 * 取值须与 electron-builder.json 的 appId 保持一致
 */
const WINDOWS_APP_USER_MODEL_ID = 'top.hyizhou.codingquotabar';

/**
 * 系统通知的应用标识：Electron 默认生成 electron.app.<可执行文件产品名>，与快捷方式上的标识不一致时
 * 通知无法归属到本应用；显式设为安装器写入的标识。商店版（MSIX）由包身份提供标识，不可覆盖
 */
export function applyWindowsAppIdentity(): void {
  if (!isStoreBuild()) {
    app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  }
}

/**
 * 开机自启注册表值名：固定为 Electron 的历史默认值（electron.app.<可执行文件产品名>）。
 * setLoginItemSettings 默认用应用标识作值名，应用标识变更后若不固定，
 * 已开启自启的用户会多出一条新值名的自启项，且关闭自启时删不到旧项
 */
export const LOGIN_ITEM_NAME = 'electron.app.Coding Quota Bar';

/**
 * 从可执行文件路径解析 MSIX 包族名（PFN）
 * 安装目录形如 C:\Program Files\WindowsApps\<Name>_<ver>_<arch>__<hash>\...
 * PFN = <Name>_<hash>
 */
function getPackageFamilyName(): string {
  let dir = path.dirname(process.execPath);
  for (;;) {
    const m = path.basename(dir).match(/^(.+)_(\d+(?:\.\d+){3})_([A-Za-z0-9]+)__(.+)$/);
    if (m) return `${m[1]}_${m[4]}`;
    dir = path.dirname(dir);
  }
}

/**
 * 商店版数据隔离：userData 重定向到包专属目录
 * %LOCALAPPDATA%\Packages\<PFN>\LocalState\Roaming\<应用名>
 * 该目录随包生命周期管理，卸载商店版即整体清除，不留残留；
 * 仅真实 MSIX 环境（process.windowsStore）启用，CQB_STORE=1 开发模拟不改变数据路径
 */
export function applyStoreDataIsolation(): void {
  if (process.windowsStore !== true) return;

  const isolated = path.join(
    process.env.LOCALAPPDATA!,
    'Packages',
    getPackageFamilyName(),
    'LocalState',
    'Roaming',
    'coding-quota-bar'
  );
  app.setPath('userData', isolated);
  app.setPath('crashDumps', path.join(isolated, 'CrashDumps'));
}

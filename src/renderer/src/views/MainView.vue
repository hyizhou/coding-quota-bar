<!--
  主弹窗主页：服务商 tab + 多账户切换 + 各服务商专属区块（Section 组件）分发，
  含总览卡片（ProviderOverview）、手动刷新、更新横幅与并发测试入口。
-->
<template>
  <div class="view-main">
    <header class="header">
      <div class="header-actions">
        <button
          class="icon-btn pin-btn"
          :class="{ active: pinMode !== 'unpinned', desktop: pinMode === 'pinned-desktop' }"
          :title="$t('main.pinWindow')"
          @click="togglePin"
        >
          <svg v-if="pinMode === 'unpinned'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24Z"/>
          </svg>
          <svg v-else-if="pinMode === 'pinned-top'" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24Z"/>
          </svg>
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="17" x2="12" y2="20"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24Z"/><line x1="6" y1="21" x2="18" y2="21" stroke-width="2"/>
          </svg>
        </button>
        <button class="icon-btn" :title="$t('main.toggleTheme')" @click="toggleTheme">
          <svg v-if="isDark" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
          </svg>
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
          </svg>
        </button>
        <button class="icon-btn" :title="$t('main.settingsBtn')" @click="$emit('open-settings')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
        </button>
        <button class="icon-btn" :title="$t('main.refreshBtn')" :disabled="loading" :class="{ spinning: loading }" @click="handleRefresh">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
          </svg>
        </button>
      </div>
      <div
        v-if="providers.length > 1"
        class="provider-arrow"
        :class="{ 'arrow-hidden': showTabs }"
        @mouseenter="onTabsAreaEnter"
        @mouseleave="onTabsAreaLeave"
      >
        <svg width="10" height="6" viewBox="0 0 10 6">
          <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/>
        </svg>
      </div>
      <div
        v-if="providers.length > 1"
        class="provider-arrow-hit"
        :class="{ 'arrow-hidden': showTabs }"
        @mouseenter="onTabsAreaEnter"
        @mouseleave="onTabsAreaLeave"
      ></div>
    </header>
    <div v-if="providers.length > 1" class="provider-tabs" :class="{ expanded: showTabs }" @mouseenter="onTabsAreaEnter" @mouseleave="onTabsAreaLeave" @wheel="onTabsWheel">
      <button
        class="provider-tab"
        :class="{ active: showOverview }"
        @click="setActiveProvider(OVERVIEW_KEY)"
      >
        {{ $t('main.overview') }}
      </button>
      <button
        v-for="p in providers"
        :key="p.key"
        class="provider-tab"
        :class="{ active: activeProviderKey === p.key }"
        @click="setActiveProvider(p.key)"
      >
        {{ p.name }}
      </button>
    </div>

    <div class="main-body">
      <template v-if="initialLoading">
        <div class="skeleton-group">
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-card"></div>
          <div class="skeleton skeleton-card"></div>
        </div>
      </template>
      <template v-else-if="providers.length === 0">
        <div class="empty-state">
          <p>{{ $t('main.emptyState') }}</p>
          <p class="hint">{{ $t('main.emptyHint') }}</p>
        </div>
      </template>

      <template v-else>
        <div class="view-stack">
          <Transition :name="viewSlideName">
            <ProviderOverview v-if="showOverview" :providers="providers" @select-provider="handleOverviewSelect" />
            <!-- key 保证服务商之间互切也走 Transition 进出场，而非原地复用 -->
            <div v-else-if="activeProvider" :key="activeProvider.key" class="provider-section">
          <div class="provider-name-row">
            <span class="provider-name" :class="{ clickable: !!activeProvider.websiteUrl }" @click="openProviderWebsite(activeProvider.websiteUrl)">{{ activeProvider.name }}</span>
            <!-- 账户切换按钮：仅当 2 个及以上账户时显示 -->
            <div v-if="activeProvider.accounts.length > 1 && activeProvider.key !== 'openrouter'" class="account-tabs" @wheel="onTabsWheel">
              <button
                v-for="(acc, idx) in activeProvider.accounts"
                :key="acc.id"
                class="account-tab"
                :class="{ active: getActiveAccountId(activeProvider) === acc.id }"
                @click="setActiveAccount(activeProvider, acc.id)"
              >
                {{ acc.label || $t('main.defaultAccountLabel', { n: idx + 1 }) }}
              </button>
            </div>
            <div class="provider-name-actions">
              <ResetPackageBadge :reset-packages="getActiveAccount(activeProvider)?.resetPackages" />
              <span v-if="isPlanExpired(activeProvider)" class="provider-level-expired">{{ $t('main.expired') }}</span>
              <FloatingTooltip v-if="getActiveAccount(activeProvider)?.level" position="bottom" align="right" :rows="getSubRows(getActiveAccount(activeProvider)!.subscription)">
                <span class="provider-level">{{ getActiveAccount(activeProvider)!.level }}</span>
              </FloatingTooltip>
              <button
                v-if="activeProvider.key === 'zhipu'"
                class="icon-btn concurrency-btn"
                :title="$t('concurrencyTest.tooltip')"
                @click="$emit('open-concurrency-test')"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
                </svg>
              </button>
            </div>
          </div>

          <template v-if="getActiveAccount(activeProvider)">
            <!-- 数据未到（新开账户/首次刷新未完成）：显示加载中占位，数据到达后由下方 Section 替换 -->
            <div v-if="getActiveAccount(activeProvider)!.loading" class="loading-card">
              <span class="loading-spinner"></span>
              <span class="loading-text">{{ $t('main.loading') }}</span>
            </div>
            <!-- OpenRouter 的错误在 Key 卡内部展示，账户卡与其他 Key 不受单个 Key 失败影响 -->
            <div v-else-if="getActiveAccount(activeProvider)!.error && activeProvider.key !== 'openrouter'" class="error-card">
              <span class="error-icon">!</span>
              <span class="error-text">
                <template v-if="getActiveAccount(activeProvider)!.error === 'TOKEN_EXPIRED'">
                  <template v-if="activeProvider.key === 'codex'">{{ $t('main.codexTokenExpired') }}</template>
                  <template v-else>
                    {{ activeProvider.key === 'mimo' ? $t('main.mimoTokenExpired') : activeProvider.key === 'opencode-go' ? $t('main.opencodegoTokenExpired') : activeProvider.key === 'qoder' ? $t('main.qoderTokenExpired') : activeProvider.key === 'stepfun' ? $t('main.stepfunTokenExpired') : activeProvider.key === 'qwen' ? $t('main.qwenTokenExpired') : activeProvider.key === 'commandcode' ? $t('main.commandcodeTokenExpired') : $t('main.deepseekTokenExpired') }}
                    <button class="relogin-btn" @click="$emit('open-settings')">{{ $t('main.reloginBtn') }}</button>
                  </template>
                </template>
                <template v-else>{{ formatError(getActiveAccount(activeProvider)!.error!) }}</template>
                <CopyButton :text="errorCopyText(activeProvider.key, getActiveAccount(activeProvider)!)" />
              </span>
            </div>
            <template v-else>
              <ZaiSection v-if="activeProvider.key === 'zhipu'" :account="getActiveAccount(activeProvider)!" @open-usage-stats="onOpenZaiUsageStats" />
              <MiniMaxSection v-else-if="activeProvider.key === 'minimax'" :account="getActiveAccount(activeProvider)!" />
              <DeepSeekSection v-else-if="activeProvider.key === 'deepseek'" :account="getActiveAccount(activeProvider)!" />
              <MiMoSection v-else-if="activeProvider.key === 'mimo'" :account="getActiveAccount(activeProvider)!" />
              <OpenCodeGoSection v-else-if="activeProvider.key === 'opencode-go'" :account="getActiveAccount(activeProvider)!" />
              <KimiSection v-else-if="activeProvider.key === 'kimi'" :account="getActiveAccount(activeProvider)!" />
              <CommandCodeSection v-else-if="activeProvider.key === 'commandcode'" :account="getActiveAccount(activeProvider)!" />
              <CodexSection v-else-if="activeProvider.key === 'codex'" :account="getActiveAccount(activeProvider)!" />
              <QoderSection v-else-if="activeProvider.key === 'qoder'" :account="getActiveAccount(activeProvider)!" />
              <StepFunSection v-else-if="activeProvider.key === 'stepfun'" :account="getActiveAccount(activeProvider)!" />
              <QwenSection v-else-if="activeProvider.key === 'qwen'" :account="getActiveAccount(activeProvider)!" />
              <OpenRouterSection v-else-if="activeProvider.key === 'openrouter'" :accounts="activeProvider.accounts" />
              <DeepSeekServiceStatus v-if="activeProvider.key === 'deepseek' && !getActiveAccount(activeProvider)!.error" :account="getActiveAccount(activeProvider)!" />
            </template>
          </template>
            </div>
          </Transition>
        </div>
      </template>
    </div>

    <UpdateBanner
      v-if="updateNotification && !storeBuild"
      :version="updateNotification.version"
      @click="handleUpdateBannerClick"
      @close="updateNotification = null"
    />

    <footer class="footer">
      <span>{{ lastUpdateText }}</span>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import FloatingTooltip from '../components/FloatingTooltip.vue'
import UpdateBanner from '../components/UpdateBanner.vue'
import ProviderOverview from '../components/overview/ProviderOverview.vue'
import ZaiSection from '../components/zai/ZaiSection.vue'
import MiniMaxSection from '../components/minimax/MiniMaxSection.vue'
import ResetPackageBadge from '../components/ResetPackageBadge.vue'
import DeepSeekServiceStatus from '../components/deepseek/DeepSeekServiceStatus.vue'
import OpenCodeGoSection from '../components/opencode-go/OpenCodeGoSection.vue'
import KimiSection from '../components/kimi/KimiSection.vue'
import CommandCodeSection from '../components/commandcode/CommandCodeSection.vue'
import CodexSection from '../components/codex/CodexSection.vue'
import OpenRouterSection from '../components/openrouter/OpenRouterSection.vue'
import QoderSection from '../components/qoder/QoderSection.vue'
import QwenSection from '../components/qwen/QwenSection.vue'
import CopyButton from '../components/CopyButton.vue'
import type { ProviderUsageData, AccountUsageData, UsageState, WindowPinMode } from '../types'
import { useTheme } from '../composables/useTheme'

// DeepSeekSection / MiMoSection / StepFunSection 内部直接引用 chart.js → 异步加载，
// 打开对应 provider tab 时才下载 chart-lib chunk
const DeepSeekSection = defineAsyncComponent(() => import('../components/deepseek/DeepSeekSection.vue'))
const MiMoSection = defineAsyncComponent(() => import('../components/mimo/MiMoSection.vue'))
const StepFunSection = defineAsyncComponent(() => import('../components/stepfun/StepFunSection.vue'))

const emit = defineEmits<{
  'open-settings': [options?: { checkUpdate?: boolean }]
  'open-concurrency-test': []
  'open-zai-usage-stats': [accountId: string, accountLabel?: string]
}>()

/** 智谱额度卡片点击 → 通知 App 切换到用量统计页 */
function onOpenZaiUsageStats(accountId: string, accountLabel?: string): void {
  emit('open-zai-usage-stats', accountId, accountLabel)
}

const { t, locale } = useI18n()
const { isDark, toggleTheme } = useTheme()

const providers = ref<ProviderUsageData[]>([])
const lastUpdate = ref('')
const loading = ref(false)
const initialLoading = ref(true)
const updateNotification = ref<{ version: string } | null>(null)
const storeBuild = ref(false)
const now = ref(Date.now())
const pinMode = ref<WindowPinMode>('unpinned')
const showTabs = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | null = null
let offUpdateStatus: (() => void) | null = null
let offUsageDataUpdated: (() => void) | null = null
let offWindowPinnedState: (() => void) | null = null
let nowTimer: ReturnType<typeof setInterval> | null = null

function onTabsAreaEnter() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
  showTabs.value = true
}

function onTabsAreaLeave() {
  hideTimer = setTimeout(() => { showTabs.value = false }, 150)
}

// Provider Tab 状态
const OVERVIEW_KEY = '__overview'
const STORAGE_KEY_ACCOUNTS = 'active-accounts'
const STORAGE_KEY_PROVIDER = 'active-provider'
const activeAccounts = ref<Record<string, string>>({})
const activeProviderKey = ref('')
// tab 切换方向：总览在最左，按目标 tab 相对当前位置决定左/右滑入
const viewSlideName = ref<'slide-forward' | 'slide-backward'>('slide-forward')

function saveActiveAccounts() {
  try { localStorage.setItem(STORAGE_KEY_ACCOUNTS, JSON.stringify(activeAccounts.value)) } catch {}
}

function restoreActiveAccounts() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_ACCOUNTS)
    if (saved) activeAccounts.value = JSON.parse(saved)
  } catch {}
}

function restoreActiveProvider() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_PROVIDER)
    if (saved) activeProviderKey.value = saved
  } catch {}
}

/** tab 序号：总览为 0，服务商按 tab 栏顺序排位；未知 key 返回 -1 */
function providerTabIndex(key: string): number {
  if (key === OVERVIEW_KEY) return 0
  return providers.value.findIndex(p => p.key === key) + 1
}

function setActiveProvider(key: string) {
  const targetIndex = providerTabIndex(key)
  const currentIndex = providerTabIndex(activeProviderKey.value || OVERVIEW_KEY)
  // 向左切（含返回总览）反向滑入；首次进入或未知 key 保持前进方向
  viewSlideName.value = targetIndex >= 0 && targetIndex < currentIndex ? 'slide-backward' : 'slide-forward'
  activeProviderKey.value = key
  try { localStorage.setItem(STORAGE_KEY_PROVIDER, key) } catch {}
}

const activeProvider = computed(() => {
  if (showOverview.value) return undefined
  if (providers.value.length === 0) return undefined
  if (providers.value.length === 1) return providers.value[0]
  const key = activeProviderKey.value || providers.value[0]?.key
  return providers.value.find(p => p.key === key) || providers.value[0]
})

const showOverview = computed(() =>
  providers.value.length > 1 && (!activeProviderKey.value || activeProviderKey.value === OVERVIEW_KEY)
)

function getActiveAccountId(p: ProviderUsageData): string {
  return activeAccounts.value[p.key] || (p.accounts[0]?.id ?? '')
}

function getActiveAccount(p: ProviderUsageData): AccountUsageData | undefined {
  const id = getActiveAccountId(p)
  return p.accounts.find(a => a.id === id) || p.accounts[0]
}

function isPlanExpired(p: ProviderUsageData): boolean {
  return getActiveAccount(p)?.subscription?.status === 'EXPIRED'
}

function setActiveAccount(p: ProviderUsageData, accountId: string): void {
  activeAccounts.value[p.key] = accountId
  saveActiveAccounts()
}

// 总览卡片点击：跳转服务商并联动选中对应账户
function handleOverviewSelect(key: string, accountId?: string): void {
  setActiveProvider(key)
  if (!accountId) return
  const provider = providers.value.find(p => p.key === key)
  if (provider) setActiveAccount(provider, accountId)
}

const lastUpdateText = computed(() => {
  if (!lastUpdate.value) return t('main.lastUpdateFallback')
  try {
    const date = new Date(lastUpdate.value)
    const diffMins = Math.floor((now.value - date.getTime()) / 60000)
    if (diffMins < 1) return t('main.justNow')
    if (diffMins < 60) return t('main.minutesAgo', { n: diffMins })
    if (diffMins < 1440) return t('main.hoursAgo', { n: Math.floor(diffMins / 60) })
    return date.toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' })
  } catch { return lastUpdate.value }
})

function applyState(state: UsageState) {
  providers.value = state.providers
  lastUpdate.value = state.lastUpdate
  initialLoading.value = false
  restoreActiveAccounts()
  restoreActiveProvider()
}

async function fetchData() {
  try {
    const state = await window.electronAPI.getUsageData()
    if (state) applyState(state)
  } catch (e) { console.error('[MainView] fetch failed:', e) }
}

async function handleRefresh() {
  loading.value = true
  try {
    const state = await window.electronAPI.refreshUsage()
    if (state) applyState(state)
  } catch (e) { console.error('[MainView] refresh failed:', e) }
  finally { loading.value = false }
}

function formatError(msg: string): string {
  // 去掉 [Zai] 等前缀，保留核心信息
  return msg.replace(/^\[[\w]+\]\s*/, '')
}

/** 错误复制原文（含 provider:account 标识与未翻译的错误码，便于反馈排查） */
function errorCopyText(providerKey: string, account: AccountUsageData): string {
  return `[${providerKey}:${account.id}] ${account.error ?? ''}`.trim()
}

function openProviderWebsite(url?: string) {
  if (url) window.electronAPI.openExternal(url)
}

function togglePin() {
  const next: WindowPinMode =
    pinMode.value === 'unpinned' ? 'pinned-top'
    : pinMode.value === 'pinned-top' ? 'pinned-desktop'
    : 'unpinned'
  pinMode.value = next
  window.electronAPI.setWindowPinned(next)
}

function getSubRows(sub: AccountUsageData['subscription']) {
  if (!sub) return []
  const rows: { label: string; value: string }[] = [
    { label: t('subscription.plan'), value: sub.plan },
  ]
  if (sub.currentRenewTime) rows.push({ label: t('subscription.subDate'), value: sub.currentRenewTime })
  if (sub.nextRenewTime) rows.push({ label: t('subscription.nextRenew'), value: sub.nextRenewTime })
  rows.push({ label: t('subscription.autoRenew'), value: sub.autoRenew ? t('subscription.yes') : t('subscription.no') })
  if (sub.actualPrice) rows.push({ label: t('subscription.actualPrice'), value: String(sub.actualPrice) })
  if (sub.renewPrice) rows.push({ label: t('subscription.renewPrice'), value: String(sub.renewPrice) })
  return rows
}

// tabs 滚轮平滑滚动：每个滚动容器独立维护目标位置，rAF 插值逼近
const tabScrollAnims = new WeakMap<HTMLElement, { target: number; raf: number | null }>()

function onTabsWheel(e: WheelEvent) {
  const el = e.currentTarget as HTMLElement
  // 取绝对值更大的轴向：滚轮纵向滚动转横向，触摸板横向手势保持原方向
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  const max = el.scrollWidth - el.clientWidth
  if (max <= 0) return
  const anim = tabScrollAnims.get(el) ?? { target: el.scrollLeft, raf: null }
  anim.target = Math.max(0, Math.min(max, anim.target + delta))
  tabScrollAnims.set(el, anim)
  if (anim.raf == null) anim.raf = requestAnimationFrame(() => stepTabScroll(el))
  e.preventDefault()
}

function stepTabScroll(el: HTMLElement) {
  const anim = tabScrollAnims.get(el)
  if (!anim) return
  const diff = anim.target - el.scrollLeft
  if (Math.abs(diff) < 1) {
    el.scrollLeft = anim.target
    anim.raf = null
    return
  }
  el.scrollLeft += diff * 0.25
  anim.raf = requestAnimationFrame(() => stepTabScroll(el))
}

function handleUpdateBannerClick() {
  updateNotification.value = null
  emit('open-settings', { checkUpdate: true })
}

nowTimer = setInterval(() => { now.value = Date.now() }, 60000)

onMounted(async () => {
  fetchData()
  // 监听主进程推送的数据更新
  offUsageDataUpdated = window.electronAPI.onUsageDataUpdated((data) => {
    if (data) applyState(data)
  })
  // 监听窗口固定状态
  offWindowPinnedState = window.electronAPI.onWindowPinnedState((mode) => {
    pinMode.value = mode
  })
  // 视图切换（进设置页等）会卸载并重挂载 MainView，本地 pinMode 随之复位；
  // 以主进程状态为准拉取一次，保证固定按钮反映窗口真实状态
  pinMode.value = await window.electronAPI.getWindowPinned()
  // 监听主进程推送的更新状态
  offUpdateStatus = window.electronAPI.onUpdateStatusChanged((status) => {
    if (status.phase === 'available' || status.phase === 'downloading') {
      updateNotification.value = { version: status.version || '' }
    } else {
      updateNotification.value = null
    }
  })
  // 恢复持久化的更新状态
  const config = await window.electronAPI.getConfig()
  const { version, storeBuild: isStore } = await window.electronAPI.getBuildInfo()
  storeBuild.value = isStore
  const us = config?.updateStatus
  if (us && us.version && us.version > version && us.phase !== 'ready') {
    updateNotification.value = { version: us.version }
  }
})

onUnmounted(() => {
  if (nowTimer) {
    clearInterval(nowTimer)
    nowTimer = null
  }

  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }

  offUsageDataUpdated?.()
  offUsageDataUpdated = null

  offWindowPinnedState?.()
  offWindowPinnedState = null

  offUpdateStatus?.()
  offUpdateStatus = null
})
</script>

<style scoped>
.view-main {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.header {
  position: relative;
}

.provider-arrow {
  position: absolute;
  bottom: -14px;
  left: 50%;
  transform: translateX(-50%);
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 16px;
  cursor: pointer;
  color: var(--text-tertiary);
  opacity: 0.4;
  transition: opacity 0.2s, color 0.2s;
  z-index: 20;
}

.provider-arrow:hover {
  opacity: 1;
  color: var(--text-secondary);
}

.provider-arrow.arrow-hidden {
  opacity: 0 !important;
  pointer-events: none;
}

.provider-arrow-hit {
  position: absolute;
  bottom: -14px;
  left: 50%;
  transform: translateX(-50%);
  width: 180px;
  height: 14px;
  z-index: 19;
  /* 交互触发带须显式脱离 header 的 drag 区：Electron 44 起 drag 区域
     拦截真实鼠标事件，无 no-drag 则 mouseenter 不送达，切换栏无法悬停展开 */
  -webkit-app-region: no-drag;
}

.provider-arrow-hit.arrow-hidden {
  pointer-events: none;
}

.main-body {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 10px 10px 0;
}

/* 过渡定位基准：无水平 padding，absolute + width:100% 与正常流宽度一致，避免切换瞬间宽度跳变 */
.view-stack {
  position: relative;
}

.main-body::-webkit-scrollbar { width: 3px; }
.main-body::-webkit-scrollbar-thumb { background: transparent; border-radius: 2px; }
.main-body:hover::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); }

.provider-section {
  margin-bottom: 10px;
}

/* 总览 ↔ 服务商详情 交叉滑动：两页同时进出、整页推入，与主/设置页切换手法一致 */
.slide-forward-enter-active,
.slide-forward-leave-active,
.slide-backward-enter-active,
.slide-backward-leave-active {
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
  position: absolute;
  width: 100%;
}

.slide-forward-enter-from { transform: translateX(100%); }
.slide-forward-leave-to { transform: translateX(-100%); }
.slide-backward-enter-from { transform: translateX(-100%); }
.slide-backward-leave-to { transform: translateX(100%); }

.provider-tabs {
  display: flex;
  /* safe center：不溢出时居中；溢出时回退起始对齐，保证所有 tab 都可滚动到 */
  justify-content: safe center;
  gap: 2px;
  background: var(--bg-tab-bar);
  border-radius: 8px;
  max-height: 0;
  overflow: hidden;
  overflow-x: hidden;
  opacity: 0;
  margin: 0 10px;
  padding: 0 2px;
  transition: max-height 0.25s cubic-bezier(0.4, 0, 0.2, 1),
              opacity 0.2s ease,
              margin 0.25s cubic-bezier(0.4, 0, 0.2, 1),
              padding 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.provider-tabs.expanded {
  max-height: 40px;
  overflow-x: auto;
  opacity: 1;
  margin-bottom: 8px;
  padding: 2px;
}

.provider-tab {
  font-size: 12px;
  padding: 3px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.2s, color 0.2s, box-shadow 0.2s;
}
.provider-tab:hover {
  color: var(--text-secondary);
}
.provider-tab.active {
  color: var(--text-heading);
  font-weight: 600;
  background: var(--bg-tab-active);
  box-shadow: var(--shadow-tab-active);
}

.provider-tabs::-webkit-scrollbar {
  display: none;
}
.provider-tabs {
  scrollbar-width: none;
}

.provider-name-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 6px;
}

.provider-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-heading);
  white-space: nowrap;
}
.provider-name.clickable {
  cursor: pointer;
  transition: opacity 0.15s;
}
.provider-name.clickable:hover {
  opacity: 0.8;
}

.account-tabs {
  display: flex;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.account-tabs::-webkit-scrollbar {
  display: none;
}

.account-tab {
  font-size: 11px;
  padding: 1px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
  line-height: 1;
}
.account-tab:hover {
  border-color: var(--border-default);
}
.account-tab.active {
  color: var(--text-heading);
  font-weight: 600;
  border-color: var(--border-default);
}

.provider-name-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  flex-shrink: 0;
  /* 服务商切换栏展开热区（provider-arrow-hit）是 z-index:19 的绝对定位层，
     盖在本行内容之上；徽章簇必须以更高 z-index 浮在热区上方，
     否则鼠标落在徽章/等级/并发按钮及其间隙时会穿透热区，触发切换栏展开 */
  position: relative;
  z-index: 21;
}

/* 等级徽章的 tooltip wrapper：转为 inline-flex 后高度=徽章实际高度，
   行盒基线不再参与布局，父级 align-items: center 才能真正对齐两个不同高度徽章的视觉中心 */
.provider-name-actions .ft-wrapper {
  display: inline-flex;
  align-items: center;
  line-height: 1;
}

.provider-level {
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  background: #555;
  padding: 2px 6px;
  border-radius: 8px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  white-space: nowrap;
  line-height: 1;
  cursor: default;
}

.provider-level-expired {
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  background: #dc2626;
  padding: 2px 6px;
  border-radius: 8px;
  letter-spacing: 0.5px;
  white-space: nowrap;
  line-height: 1;
  cursor: default;
}

.provider-name-row > .ft-wrapper {
  margin-left: auto;
  flex-shrink: 0;
  line-height: 1;
}

.concurrency-btn {
  padding: 2px !important;
  opacity: 0.5;
  color: var(--text-secondary);
}
.concurrency-btn:hover {
  opacity: 1;
  color: var(--color-info, #3B82F6);
}

.provider-section .quota-row-single .quota-card {
  margin-bottom: 6px;
}

.quota-row-pair {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}

.quota-row-pair .quota-card {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
}

.quota-row-pair .quota-label {
  font-size: 11px;
}

.quota-row-pair .quota-percent {
  font-size: 14px;
}

.quota-row-pair .reset-text {
  font-size: 9px;
}

.empty-state {
  text-align: center;
  padding: 24px 12px;
  color: var(--text-empty);
}
.empty-state p { margin-bottom: 4px; }
.empty-state .hint { font-size: 11px; color: var(--text-empty-hint); }

.error-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-error);
  border: 1px solid var(--border-error);
  border-radius: 8px;
  margin-bottom: 6px;
}

.error-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #ef4444;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.error-text {
  font-size: 12px;
  color: var(--text-error);
  line-height: 1.4;
}

.loading-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  margin-bottom: 6px;
}

.loading-spinner {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--border-default);
  border-top-color: var(--text-secondary);
  animation: loading-spin 0.8s linear infinite;
}

.loading-text {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.4;
}

@keyframes loading-spin {
  to { transform: rotate(360deg); }
}

.relogin-btn {
  font-size: 11px;
  padding: 2px 8px;
  margin-left: 6px;
  border: 1px solid #3B82F6;
  border-radius: 4px;
  background: transparent;
  color: #3B82F6;
  cursor: pointer;
}

.relogin-btn:hover {
  background: #3B82F6;
  color: #fff;
}

.skeleton-group {
  padding: 4px 0;
}

.skeleton {
  border-radius: 8px;
  background: linear-gradient(90deg, var(--skeleton-a) 25%, var(--skeleton-b) 50%, var(--skeleton-a) 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s ease-in-out infinite;
}

.skeleton-title {
  width: 60px;
  height: 16px;
  margin-bottom: 8px;
}

.skeleton-card {
  height: 68px;
  margin-bottom: 6px;
}

@keyframes shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.spinning svg {
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* Pin button: hidden by default, visible on window hover */
.pin-btn {
  opacity: 0;
  transition: opacity 0.15s, background 0.15s, color 0.15s;
}

.header:hover .pin-btn {
  opacity: 1;
}

.pin-btn.active {
  opacity: 1;
  color: var(--text-primary);
}

/* 固定且不置顶（桌面模式）：以次级文字色区分于置顶固定 */
.pin-btn.desktop {
  color: var(--text-secondary);
}
</style>

<!--
  Command Code 专属卡片区块：按 5 小时、周、月度顺序渲染额度卡，
  并在账户余额存在时展示月度额度与加购额度明细。
-->
<template>
  <div v-for="quota in sortedQuotas" :key="quota.limitType!" class="quota-row">
    <ModelQuotaCard :title="quotaTitle(quota)" :quotas="[quota]" />
  </div>
  <BalanceCard
    v-if="account.balance"
    :label="$t('quota.commandcodeBalance')"
    :value="balanceValue(account.balance)"
    :items="balanceItems(account.balance)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BalanceCard from '../BalanceCard.vue'
import ModelQuotaCard from '../ModelQuotaCard.vue'
import type { AccountUsageData, QuotaItem } from '../../types'
import type { BalanceCardItem } from '../BalanceCard.vue'

interface CommandCodeBalance {
  total: string
  gift: string
  cash: string
  frozen: string
  currency: string
}

const props = defineProps<{
  account: AccountUsageData
}>()

const { t } = useI18n()

const sortedQuotas = computed<QuotaItem[]>(() => {
  // 顺序：5h → weekly → monthly，与额度重置节奏一致；未知窗口排后
  const order = ['commandcode-5h', 'commandcode-weekly', 'commandcode-monthly']
  return [...(props.account.quotas ?? [])].sort((a, b) => {
    const ai = order.indexOf(a.limitType ?? '')
    const bi = order.indexOf(b.limitType ?? '')
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
  })
})

function quotaTitle(quota: QuotaItem): string {
  const params = quota.labelParams ?? {}
  const title = t(quota.label, params)
  const usedCredits = params.usedCredits
  const totalCredits = params.totalCredits

  // 仅月度额度已知完整区间时，标题追加接口返回的绝对 Credits 数值
  if (quota.limitType === 'commandcode-monthly' && isNonEmptyString(usedCredits) && isNonEmptyString(totalCredits)) {
    return `${title} · ${t('quota.commandcodeCreditsAmount', { used: usedCredits, total: totalCredits })}`
  }
  return title
}

function balanceValue(balance: CommandCodeBalance): string {
  return `${currencySymbol(balance.currency)}${balance.total}`
}

function balanceItems(balance: CommandCodeBalance): BalanceCardItem[] {
  const items: BalanceCardItem[] = [{
    label: t('quota.commandcodeMonthlyBalance'),
    value: `$${balance.gift}`,
  }]

  if (Number.parseFloat(balance.cash) > 0) {
    items.push({
      label: t('quota.commandcodePurchased'),
      value: `$${balance.cash}`,
    })
  }
  return items
}

function currencySymbol(currency: string): string {
  return currency === 'CNY' ? '¥' : '$'
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}
</script>

<style scoped>
.quota-row {
  margin-bottom: 6px;
}
</style>

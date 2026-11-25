<!--
  Kimi Code 专属卡片区块：7 天主窗口与各滚动限速窗口各一张额度卡（ModelQuotaCard），
  按接口返回顺序排列（主窗口在前），不重排。
-->
<template>
  <div v-for="(quota, index) in quotas" :key="index" class="quota-row">
    <ModelQuotaCard :title="quotaTitle(quota)" :quotas="[quota]" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ModelQuotaCard from '../ModelQuotaCard.vue'
import type { AccountUsageData, QuotaItem } from '../../types'

const props = defineProps<{
  account: AccountUsageData
}>()

const { t } = useI18n()

const quotas = computed<QuotaItem[]>(() => props.account.quotas ?? [])

function quotaTitle(quota: QuotaItem): string {
  return t(quota.label, quota.labelParams ?? {})
}
</script>

<style scoped>
.quota-row {
  margin-bottom: 6px;
}
</style>

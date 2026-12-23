<template>
  <material-popup-btn v-if="btnLabel" :class="$style.qualityBtn" @mouseenter="handleMsEnter">
    <button
      type="button"
      :class="[$style.btn, isSwitching && $style.switching]"
      :aria-label="$t('player__play_quality')"
      :title="$t('player__play_quality')"
    >
      <span :class="[$style.badge, $style[btnBadgeClass]]">{{ btnLabel }}</span>
    </button>
    <template #content>
      <ul :class="$style.qualityList" role="menu">
        <li
          v-for="option in qualityOptions"
          :key="option.value"
          role="menuitem"
          :class="[$style.qualityItem, option.active && $style.active, isSwitching && $style.disabled]"
          @click.stop="handleMenuClick(option)"
        >
          <span :class="[$style.qualityName, option.active && $style.activeName]">{{ option.label }}</span>
          <span :class="[$style.qualityBadge, $style[option.badgeClass]]">{{ option.badge }}</span>
          <span v-if="option.size" :class="$style.qualitySize">({{ option.size }})</span>
        </li>
      </ul>
    </template>
  </material-popup-btn>
</template>

<script>
import { computed } from '@common/utils/vueTools'
import usePlayQuality from '@renderer/utils/compositions/usePlayQuality'

export default {
  name: 'PlayQualityBtn',
  setup() {
    const { qualityOptions, isSwitching, switchQuality, ensureQualityDetail } = usePlayQuality()

    // 按钮上显示当前档位的短名：128K / HQ / SQ / Hi-Res / Atmos / Master
    const btnLabel = computed(() => {
      const item = qualityOptions.value.find(option => option.active)
      return item ? item.badge : ''
    })
    const btnBadgeClass = computed(() => {
      const item = qualityOptions.value.find(option => option.active)
      return item ? item.badgeClass : 'badgeNormal'
    })

    const handleMsEnter = () => {
      void ensureQualityDetail()
    }

    const handleMenuClick = item => {
      if (!item || isSwitching.value) return
      void switchQuality(item.value)
    }

    return {
      qualityOptions,
      isSwitching,
      btnLabel,
      btnBadgeClass,
      handleMsEnter,
      handleMenuClick,
    }
  },
}
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.qualityBtn {
  flex: none;
  height: 100%;
}

.btn {
  padding: 0 2px;
  min-width: 32px;
  height: 100%;
  font-size: 12px;
  line-height: 1.2;
  color: var(--color-button-font);
  background-color: transparent;
  border: none;
  cursor: pointer;
  opacity: .6;
  transition: @transition-fast;
  transition-property: opacity;
  white-space: nowrap;
  display: flex;
  flex-flow: column nowrap;
  justify-content: center;
  align-items: center;

  &:hover {
    opacity: 1;
  }

  &:disabled {
    cursor: default;
    opacity: .3;
  }
}

.switching {
  opacity: .3;
}

.qualityList {
  margin: 0;
  padding: 4px;
  list-style: none;
  min-width: 190px;
  max-height: 240px;
  overflow-y: auto;
}

.qualityItem {
  display: flex;
  flex-flow: row nowrap;
  align-items: center;
  gap: 6px;
  padding: 8px;
  border-radius: @radius-border;
  cursor: pointer;
  font-size: 13px;
  line-height: 1.4;
  color: var(--color-font);
  transition: @transition-fast;
  transition-property: background-color;

  &:hover {
    background-color: var(--color-primary-background-hover);
  }

  &:active {
    background-color: var(--color-primary-background-active);
  }
}

.active {
  color: var(--color-primary);
}

.disabled {
  cursor: default;
  opacity: .5;
}

.badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 18px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  background: none;
  letter-spacing: .2px;
}

.badgeMaster { color: var(--color-quality-master); }
.badgeAtmosPlus { color: var(--color-quality-atmos-plus); }
.badgeAtmos { color: var(--color-quality-atmos); }
.badgeHires { color: var(--color-quality-hires); }
.badgeSq { color: var(--color-quality-sq); }
.badgeHq { color: var(--color-quality-hq); }
.badgeNormal { color: var(--color-quality-normal); }

.qualityName {
  flex: none;
  white-space: nowrap;
}

.qualityBadge {
  flex: none;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  background: none;
  color: var(--color-550);
  &.badgeMaster { color: var(--color-quality-master); }
  &.badgeAtmosPlus { color: var(--color-quality-atmos-plus); }
  &.badgeAtmos { color: var(--color-quality-atmos); }
  &.badgeHires { color: var(--color-quality-hires); }
  &.badgeSq { color: var(--color-quality-sq); }
  &.badgeHq { color: var(--color-quality-hq); }
  &.badgeNormal { color: var(--color-quality-normal); }
}

.qualitySize {
  flex: none;
  font-size: 12px;
  opacity: .6;
  white-space: nowrap;
}

.activeName {
  color: var(--color-primary);
}
</style>

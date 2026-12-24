<template>
  <div :class="$style.playListBtn">
    <button
      ref="dom_btn" type="button" :class="[$style.btn, btnClass]"
      :aria-label="$t('player__play_list')" @click.stop="handleShowPopup"
    >
      <svg version="1.1" xmlns="http://www.w3.org/2000/svg" xlink="http://www.w3.org/1999/xlink" :height="iconHeight" viewBox="0 0 24 24" space="preserve">
        <use xlink:href="#icon-play-list" />
      </svg>
    </button>
    <span v-if="listLength > 0" :class="$style.badge">{{ listLength > 99 ? '99+' : listLength }}</span>
    <base-popup v-model:visible="isShowPopup" :btn-el="dom_btn" @mouseenter="handleMsEnter" @mouseleave="handleMsLeave">
      <div :class="$style.popupContent">
        <div :class="$style.popupHeader">
          <span :class="$style.popupTitle">{{ $t('player__play_list') }}</span>
          <span :class="$style.popupCount">{{ $t('player__play_list_count', { num: listLength }) }}</span>
          <div :class="$style.popupActions">
            <button type="button" :class="$style.actionBtn" :disabled="!listLength || !isEditable" @click.stop="handleSaveList">
              <svg version="1.1" xmlns="http://www.w3.org/2000/svg" xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1024 1024">
                <use xlink:href="#icon-love" />
              </svg>
              <span>{{ $t('player__play_list_save') }}</span>
            </button>
            <button type="button" :class="$style.actionBtn" :disabled="!listLength || !isEditable" @click.stop="handleClearList">
              <svg version="1.1" xmlns="http://www.w3.org/2000/svg" xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1024 1024">
                <use xlink:href="#icon-delete" />
              </svg>
              <span>{{ $t('player__play_list_clear') }}</span>
            </button>
          </div>
        </div>
        <div v-if="isSavingList" :class="$style.saveRow">
          <base-input
            ref="dom_save_input" v-model="saveListName" :placeholder="$t('player__play_list_save_prompt')"
            @submit="confirmSaveList" @change="confirmSaveList" @keyup.esc="cancelSaveList"
          />
        </div>
        <div ref="dom_scrollList" :class="$style.scrollBox" @scroll.passive="handleListScroll">
          <ul v-if="isShowPopup && playList_.length" ref="dom_list" :class="$style.list">
            <li v-if="topSpacerHeight > 0" :class="$style.spacer" :style="{ height: `${topSpacerHeight}px` }" aria-hidden="true" />
            <li
              v-for="row in visibleRows" :key="row.item.id + row.index" :data-index="row.index"
              :class="[
                $style.listItem,
                { [$style.active]: row.index == playInfo.playerPlayIndex },
                { [$style.dragging]: dragState.index === row.index },
                { [$style.shifting]: dragState.offsetMap[row.index] != null && dragState.index !== row.index },
              ]"
              :style="shiftStyle(row.index)"
              :aria-label="row.item.name"
              @dblclick="handlePlay(row.index)"
              @pointerdown="handlePointerDown($event, row.index)"
            >
              <span v-if="isEditable" :class="$style.dragHandle" @pointerdown.stop="handlePointerDown($event, row.index)">
                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">
                  <path fill="currentColor" d="M8 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm8-14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />
                </svg>
              </span>
              <span :class="$style.listIndex">{{ row.index + 1 }}</span>
              <img v-if="itemPic(row.item)" loading="lazy" :class="$style.listPic" :src="itemPic(row.item)" :alt="row.item.name" @error="handlePicError">
              <span v-else :class="$style.listPic" aria-hidden="true"></span>
              <div :class="$style.listInfo">
                <div :class="$style.listNameRow">
                  <span :class="$style.listName">{{ row.item.name }}</span>
                  <span
                    v-if="row.item.music?.source != 'local' && row.item.qualityTag.quality"
                    class="no-select badge"
                    :class="[row.item.qualityTag.className, $style.listQualityBadge]"
                  >{{ row.item.qualityTag.label }}</span>
                </div>
                <span :class="$style.listSinger">{{ row.item.singer }}</span>
              </div>
              <span :class="$style.listTime">{{ row.item.interval || '--/--' }}</span>
              <button v-if="isEditable" type="button" :class="$style.listRemove" :aria-label="$t('player__play_list_remove')" @click.stop="handleRemove(row.item, row.index)">
                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">
                  <path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                </svg>
              </button>
            </li>
            <li v-if="bottomSpacerHeight > 0" :class="$style.spacer" :style="{ height: `${bottomSpacerHeight}px` }" aria-hidden="true" />
          </ul>
        </div>
        <div v-if="isShowPopup && !playList_.length" :class="$style.empty">{{ $t('player__play_list_empty') }}</div>
      </div>
    </base-popup>
  </div>
</template>

<script>
import { computed, nextTick, reactive, ref, watch, onBeforeUnmount } from '@common/utils/vueTools'
import { LIST_IDS } from '@common/constants'
import { getListMusics, removeListMusics, clearListMusics, createUserList, updateListMusicsPosition } from '@renderer/store/list/action'
import { userLists } from '@renderer/store/list/state'
import { downloadList } from '@renderer/store/download/state'
import { playInfo, playMusicInfo } from '@renderer/store/player/state'
import { playList } from '@renderer/core/player'
import { showToast } from '@renderer/utils/showToast'
import { useI18n } from '@renderer/plugins/i18n'
import { dialog } from '@renderer/plugins/Dialog'
import { getPicUrl as getOnlinePicUrl } from '@renderer/core/music/online'
import { getQualityTag } from '@renderer/utils/quality'

const playlistPicCache = new Map()
const playlistPicFetching = new Map()
const LIST_ITEM_HEIGHT = 46
const LIST_OVERSCAN = 6
const LIST_PIC_MARGIN = 160
const getPlaylistPicKey = musicInfo => `${musicInfo?.source || ''}_${musicInfo?.id || ''}`

// 列表项封面按需拉取并缓存，避免整张歌单一次性请求所有封面
const fetchPlaylistPic = (musicInfo, listId) => {
  const key = getPlaylistPicKey(musicInfo)
  if (playlistPicCache.has(key)) return Promise.resolve(playlistPicCache.get(key))
  if (playlistPicFetching.has(key)) return playlistPicFetching.get(key)
  const task = getOnlinePicUrl({
    musicInfo,
    isRefresh: false,
    listId: listId ?? undefined,
    allowToggleSource: false,
  }).then(url => {
    url = url || ''
    if (url) playlistPicCache.set(key, url)
    return url
  }).catch(err => {
    console.debug('fetch playlist pic failed:', err)
    return ''
  }).finally(() => {
    playlistPicFetching.delete(key)
  })
  playlistPicFetching.set(key, task)
  return task
}

export default {
  name: 'PlayListBtn',
  props: {
    btnClass: {
      type: [String, Array, Object],
      default: '',
    },
    iconHeight: {
      type: String,
      default: '100%',
    },
  },
  setup() {
    const t = useI18n()
    const isShowPopup = ref(false)
    const dom_btn = ref(null)
    const dom_list = ref(null)
    const dom_scrollList = ref(null)
    const list = ref([])
    const viewportHeight = ref(0)
    const scrollTop = ref(0)

    const isEditable = computed(() => !!playInfo.playerListId && playInfo.playerListId != LIST_IDS.DOWNLOAD)
    const playList_ = computed(() => list.value ?? [])
    const listLength = computed(() => (list.value ?? []).length)

    const dragState = reactive({
      active: false,
      index: -1,
      targetIndex: -1,
      startY: 0,
      currentY: 0,
      itemHeight: LIST_ITEM_HEIGHT,
      offsetMap: {},
    })

    // 播放列表仅渲染可视窗口内的行（+ 少量预渲染行），避免关闭弹层时仍常驻全部封面/DOM
    const visibleRange = computed(() => {
      const total = listLength.value
      if (!isShowPopup.value || !total) return { start: 0, end: 0 }
      const height = viewportHeight.value || 420
      let start = Math.max(0, Math.floor(scrollTop.value / LIST_ITEM_HEIGHT) - LIST_OVERSCAN)
      let end = Math.min(total, Math.ceil((scrollTop.value + height) / LIST_ITEM_HEIGHT) + LIST_OVERSCAN)
      // 拖拽时被拖行必须始终保留在 DOM 中（即使自动滚动到远处）
      if (dragState.active && dragState.index >= 0) {
        start = Math.min(start, dragState.index)
        end = Math.max(end, dragState.index + 1)
      }
      if (start >= end) return { start: 0, end: 0 }
      return { start, end }
    })
    const visibleRows = computed(() => {
      const { start, end } = visibleRange.value
      const rows = []
      for (let index = start; index < end; index++) {
        const item = list.value[index]
        if (item) rows.push({ item, index })
      }
      return rows
    })
    const topSpacerHeight = computed(() => visibleRange.value.start * LIST_ITEM_HEIGHT)
    const bottomSpacerHeight = computed(() => Math.max(0, listLength.value - visibleRange.value.end) * LIST_ITEM_HEIGHT)

    const mapListItem = item => {
      const music = item?.metadata?.musicInfo ?? item
      const key = getPlaylistPicKey(music)
      return {
        id: item?.id ?? music?.id,
        name: music?.name ?? '',
        singer: music?.singer ?? '',
        interval: music?.interval ?? '',
        meta: music?.meta ?? {},
        music,
        qualityTag: getQualityTag(music),
        pic: music?.meta?.picUrl || playlistPicCache.get(key) || '',
      }
    }

    // 可视区封面懒加载队列（并发 4，避免请求过多触发接口限制）
    const queuedPicKeys = new Set()
    const pendingPicQueue = []
    let activePicWorkers = 0
    const maxPicWorkers = 4

    const pumpPicQueue = () => {
      while (activePicWorkers < maxPicWorkers && pendingPicQueue.length) {
        const { item, key } = pendingPicQueue.shift()
        if (!item.music || item.pic || item.music.source == 'local') {
          queuedPicKeys.delete(key)
          continue
        }
        activePicWorkers++
        const listId = isEditable.value ? playInfo.playerListId : null
        void fetchPlaylistPic(item.music, listId).then(url => {
          if (url) {
            item.pic = url
          } else {
            item.picFailed = true
          }
        }).finally(() => {
          activePicWorkers--
          queuedPicKeys.delete(key)
          pumpPicQueue()
        })
      }
    }

    const queuePicLoad = item => {
      if (!item?.music || item.pic || item.picFailed || item.music.source == 'local') return
      const key = getPlaylistPicKey(item.music)
      if (queuedPicKeys.has(key)) return
      queuedPicKeys.add(key)
      pendingPicQueue.push({ item, key })
      pumpPicQueue()
    }

    const resetPicQueue = () => {
      pendingPicQueue.length = 0
      queuedPicKeys.clear()
    }

    const updateScrollMetrics = () => {
      const scrollEl = dom_scrollList.value
      if (!scrollEl) return
      viewportHeight.value = scrollEl.clientHeight
      scrollTop.value = scrollEl.scrollTop
    }

    const loadVisiblePics = () => {
      if (!isShowPopup.value) return
      const items = list.value
      if (!items.length) return
      updateScrollMetrics()
      const height = viewportHeight.value || 420
      const start = Math.max(0, Math.floor((scrollTop.value - LIST_PIC_MARGIN) / LIST_ITEM_HEIGHT))
      const end = Math.min(items.length, Math.ceil((scrollTop.value + height + LIST_PIC_MARGIN) / LIST_ITEM_HEIGHT))
      for (let index = start; index < end; index++) {
        const item = items[index]
        if (item) queuePicLoad(item)
      }
    }

    let picScrollRaf = null
    const handleListScroll = () => {
      updateScrollMetrics()
      if (picScrollRaf != null) return
      picScrollRaf = requestAnimationFrame(() => {
        picScrollRaf = null
        loadVisiblePics()
      })
    }

    watch(isShowPopup, (visible) => {
      if (!visible) {
        resetPicQueue()
        viewportHeight.value = 0
        scrollTop.value = 0
      }
    })

    const refreshList = async() => {
      const listId = playInfo.playerListId
      resetPicQueue()
      if (!listId) {
        list.value = []
        return
      }
      if (listId == LIST_IDS.DOWNLOAD) {
        // 下载列表不在普通歌单数据库中，直接读取下载任务列表
        list.value = downloadList.map(task => mapListItem(task))
      } else {
        try {
          list.value = (await getListMusics(listId)).map(item => mapListItem(item))
        } catch (err) {
          console.error('get play list failed:', err)
          list.value = []
        }
      }
      if (isShowPopup.value) {
        await nextTick()
        updateScrollMetrics()
        loadVisiblePics()
      }
    }

    watch(() => playInfo.playerListId, () => { void refreshList() }, { immediate: true })
    watch(() => playMusicInfo.musicInfo?.id, () => { void refreshList() })

    const scrollToCurrent = () => {
      const scrollEl = dom_scrollList.value
      if (!scrollEl) return
      const index = Number(playInfo.playerPlayIndex)
      if (!Number.isInteger(index) || index < 0 || index >= listLength.value) return
      const clientHeight = scrollEl.clientHeight
      const rowTop = index * LIST_ITEM_HEIGHT
      const centeredTop = rowTop - Math.max(0, (clientHeight - LIST_ITEM_HEIGHT) / 2)
      // ul 底部有 6px 内边距，总高度为 行数 * 行高 + 6
      const totalHeight = listLength.value * LIST_ITEM_HEIGHT + 6
      const maxScrollTop = Math.max(0, totalHeight - clientHeight)
      scrollEl.scrollTop = Math.max(0, Math.min(centeredTop, maxScrollTop))
      updateScrollMetrics()
    }

    let leaveTimer = null
    const handleShowPopup = async(evt) => {
      evt.stopPropagation()
      if (leaveTimer) {
        clearTimeout(leaveTimer)
        leaveTimer = null
      }
      if (isShowPopup.value) {
        isShowPopup.value = false
        return
      }
      await refreshList()
      isShowPopup.value = true
      await nextTick()
      scrollToCurrent()
      loadVisiblePics()
    }

    const handleMsEnter = () => {
      if (leaveTimer) {
        clearTimeout(leaveTimer)
        leaveTimer = null
      }
    }
    const handleMsLeave = () => {
      if (dragState.active) return
      leaveTimer = setTimeout(() => {
        leaveTimer = null
        isShowPopup.value = false
      }, 300)
    }

    const handlePlay = (index) => {
      const listId = playInfo.playerListId
      if (!listId) return
      playList(listId, index)
    }

    // 移除按钮只对列表中存在的歌曲生效
    const handleRemove = async(item, index) => {
      if (!isEditable.value) return
      const listId = playInfo.playerListId
      if (!listId) return
      await removeListMusics({ listId, ids: [item.id] })
      const next = playList_.value.slice()
      next.splice(index, 1)
      list.value = next
    }

    // 清空播放列表（不可逆操作，需二次确认）
    const handleClearList = async() => {
      if (!isEditable.value) return
      const listId = playInfo.playerListId
      if (!listId || !listLength.value) return
      if (!(await dialog.confirm(t('player__play_list_clear_confirm')))) return
      await clearListMusics([listId])
      list.value = []
      showToast(t('player__play_list_clear_done'))
    }

    // 保存为歌单：头部内嵌输入框（回车确认 / Esc 取消，失焦确认）
    const isSavingList = ref(false)
    const saveListName = ref('')
    const dom_save_input = ref(null)

    const handleSaveList = () => {
      if (!isEditable.value || !listLength.value) return
      if (isSavingList.value) {
        cancelSaveList()
        return
      }
      isSavingList.value = true
      saveListName.value = t('player__play_list_save_default', { date: formatDate() })
      void nextTick(() => {
        dom_save_input.value?.focus?.()
      })
    }

    const cancelSaveList = () => {
      isSavingList.value = false
      saveListName.value = ''
    }

    const confirmSaveList = async(name) => {
      if (!isSavingList.value) return
      isSavingList.value = false
      saveListName.value = ''
      if (!name) return
      if (userLists.some(l => l.name == name) && !(await dialog.confirm(t('list_duplicate_tip')))) return
      await createUserList({ name, list: playList_.value.map(item => item.music ?? item) })
      showToast(t('player__play_list_save_done'))
    }

    const formatDate = () => {
      const d = new Date()
      const pad = n => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    /* ------------------------------------------------------------------
     * 拖拽排序：Pointer Events，垂直单列，实时让位（live reordering），
     * 松手提交（把最终顺序一次性写入列表，避免拖动过程中反复落库）。
     * ------------------------------------------------------------------ */
    // 自动滚动（拖到列表可视区上下边缘时，容器逐帧滚动并让被拖行继续跟随指针）
    const scrollEdge = 48
    const scrollStep = 12
    let clientY = 0
    let scrollSpeed = 0
    let scrollRaf = null

    const getScrollEl = () => dom_scrollList.value

    // CSS Module 下类名会被改写，用元素自带的 data-index 定位行
    const getRows = () => {
      if (!dom_list.value) return []
      return Array.from(dom_list.value.querySelectorAll('[data-index]'))
    }

    // 依据当前指针位置计算被拖行的位移与目标索引
    const updateTargetFromPointer = () => {
      const delta = clientY - dragState.startY
      dragState.currentY = delta
      const rowH = dragState.itemHeight || 46
      const length = listLength.value
      // 交互阈值：不足半行不换位，避免抖动
      const target = Math.max(0, Math.min(length - 1, dragState.index + Math.round(delta / rowH)))
      dragState.targetIndex = target

      const offsetMap = {}
      const from = dragState.index
      const to = target
      if (from < to) {
        for (let i = from + 1; i <= to; i++) offsetMap[i] = -rowH
      } else if (from > to) {
        for (let i = to; i < from; i++) offsetMap[i] = rowH
      }
      dragState.offsetMap = offsetMap
    }

    const computeStyles = () => {
      const styles = {}
      if (!dragState.active) {
        dragState.rowStyles = styles
        return
      }
      // 仅计算当前渲染窗口内的行，避免长列表拖动时每次指针移动都遍历全量歌曲
      for (const { index: i } of visibleRows.value) {
        // 被拖行跟随指针移动
        if (i === dragState.index) {
          styles[i] = {
            transform: `translateY(${dragState.currentY}px)`,
            zIndex: 3,
          }
          continue
        }
        const offset = dragState.offsetMap[i]
        if (offset == null) continue
        styles[i] = { transform: `translateY(${offset}px)` }
      }
      dragState.rowStyles = styles
    }

    const computeScrollSpeed = () => {
      const el = getScrollEl()
      if (!el) return 0
      const rect = el.getBoundingClientRect()
      const topDist = clientY - rect.top
      const bottomDist = rect.bottom - clientY
      if (topDist < scrollEdge) {
        const ratio = Math.min(1, (scrollEdge - topDist) / scrollEdge)
        return -Math.round(ratio * scrollStep)
      }
      if (bottomDist < scrollEdge) {
        const ratio = Math.min(1, (scrollEdge - bottomDist) / scrollEdge)
        return Math.round(ratio * scrollStep)
      }
      return 0
    }

    const stopAutoScroll = () => {
      scrollSpeed = 0
      if (scrollRaf != null) {
        window.cancelAnimationFrame(scrollRaf)
        scrollRaf = null
      }
    }

    const autoScrollTick = () => {
      scrollRaf = null
      if (!dragState.active || !scrollSpeed) return
      const el = getScrollEl()
      if (!el) return
      const before = el.scrollTop
      el.scrollTop = before + scrollSpeed
      const moved = el.scrollTop - before
      if (!moved) {
        scrollSpeed = 0
        return
      }
      // 滚动后行相对视口移动，等价于指针反向移动了 -moved，保持被拖行贴住指针
      updateScrollMetrics()
      dragState.startY -= moved
      updateTargetFromPointer()
      computeStyles()
      scrollRaf = window.requestAnimationFrame(autoScrollTick)
    }

    const updateAutoScroll = () => {
      scrollSpeed = computeScrollSpeed()
      if (!scrollSpeed) {
        stopAutoScroll()
        return
      }
      if (scrollRaf == null) scrollRaf = window.requestAnimationFrame(autoScrollTick)
    }

    const handlePointerDown = (event, index) => {
      if (!isEditable.value) return
      if (event.button != null && event.button !== 0) return
      if (listLength.value < 2) return
      if (event.target?.closest?.('button[aria-label]')) return
      dragState.active = true
      dragState.index = index
      dragState.targetIndex = index
      dragState.startY = event.clientY
      dragState.currentY = 0
      dragState.offsetMap = {}
      dragState.rowStyles = {}
      const rows = getRows()
      dragState.itemHeight = rows.length ? rows[0].getBoundingClientRect().height : 46

      window.addEventListener('pointermove', handlePointerMove, { passive: false })
      window.addEventListener('pointerup', handlePointerUp)
      window.addEventListener('pointercancel', handlePointerUp)
    }

    // 实时让位：拖动中的行跟随指针，被让位区间内的行整体上/下平移一行
    const handlePointerMove = (event) => {
      if (!dragState.active) return
      clientY = event.clientY
      updateTargetFromPointer()
      computeStyles()
      updateAutoScroll()
    }

    const handlePointerUp = async() => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      stopAutoScroll()
      const from = dragState.index
      const to = dragState.targetIndex
      const wasDragging = Math.abs(dragState.currentY) > 4
      dragState.active = false
      dragState.index = -1
      dragState.targetIndex = -1
      dragState.offsetMap = {}
      dragState.rowStyles = {}
      dragState.currentY = 0

      if (!wasDragging || from === to || from < 0 || to < 0) return

      // 松手提交：本地先重排，再落库
      const next = playList_.value.slice()
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      list.value = next
      const listId = playInfo.playerListId
      if (!listId) return
      try {
        await updateOrder(listId, next)
      } catch (err) {
        console.error(err)
        void refreshList()
      }
    }

    // 通过 updateListMusicsPosition 整体覆盖顺序（position 0 + 全量 ids）
    const updateOrder = async(listId, orderedList) => {
      await updateListMusicsPosition({ listId, position: 0, ids: orderedList.map(item => item.id) })
    }

    const shiftStyle = index => dragState.rowStyles?.[index] ?? null

    onBeforeUnmount(() => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      stopAutoScroll()
      resetPicQueue()
      if (leaveTimer) clearTimeout(leaveTimer)
      if (picScrollRaf != null) {
        window.cancelAnimationFrame(picScrollRaf)
        picScrollRaf = null
      }
      if (scrollRaf != null) {
        window.cancelAnimationFrame(scrollRaf)
        scrollRaf = null
      }
    })

    const handlePicError = event => {
      // 加载失败时改为透明占位，保持空白外框（对应“无封面显示空白占位”）
      event.target.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
    }

    // 封面优先取已加载的 pic，其次取列表元数据中的 picUrl
    const itemPic = item => item?.pic || item?.meta?.picUrl || ''

    return {
      isShowPopup,
      dom_btn,
      dom_list,
      dom_scrollList,
      dom_save_input,
      playList_,
      listLength,
      visibleRows,
      topSpacerHeight,
      bottomSpacerHeight,
      isEditable,
      playInfo,
      dragState,
      isSavingList,
      saveListName,
      handleShowPopup,
      handleMsEnter,
      handleMsLeave,
      handleListScroll,
      handlePlay,
      handleRemove,
      handleClearList,
      handleSaveList,
      confirmSaveList,
      cancelSaveList,
      handlePointerDown,
      shiftStyle,
      handlePicError,
      itemPic,
    }
  },
}
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.playListBtn {
  position: relative;
  flex: none;
  display: flex;
  flex-flow: column nowrap;
  justify-content: center;
}

.btn {
  flex: none;
  height: 100%;
  transition: @transition-fast;
  transition-property: color, opacity;
  display: flex;
  flex-flow: column nowrap;
  justify-content: center;
  align-items: center;
  background-color: transparent;
  border: none;
  padding: 0;
  opacity: .6;
  cursor: pointer;

  &:hover {
    opacity: 1;
  }
  &:active {
    opacity: 1;
  }
}

.badge {
  position: absolute;
  top: -2px;
  right: -6px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background-color: var(--color-primary);
  color: #fff;
  font-size: 10px;
  line-height: 14px;
  text-align: center;
  pointer-events: none;
  box-sizing: border-box;
}

.popupContent {
  display: flex;
  flex-flow: column nowrap;
  width: 386px;
  max-width: 92vw;
  height: 420px;
  max-height: 62vh;
  padding: 0;
  overflow: hidden;
}

.popupHeader {
  display: flex;
  flex-flow: row nowrap;
  align-items: center;
  padding: 8px 10px;
  flex: none;

  .popupTitle {
    font-size: 13px;
    font-weight: 600;
    flex: none;
  }

  .popupCount {
    flex: none;
    margin-left: 6px;
    padding: 1px 7px;
    border-radius: 9px;
    background-color: var(--color-primary-alpha-900);
    color: var(--color-primary);
    font-size: 11px;
    line-height: 16px;
  }

  .popupActions {
    flex: none;
    margin-left: auto;
    display: flex;
    flex-flow: row nowrap;
    gap: 4px;
  }

  .actionBtn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 3px 8px;
    border: none;
    border-radius: 3px;
    background-color: transparent;
    color: var(--color-font);
    font-size: 11px;
    cursor: pointer;
    opacity: .7;
    transition: @transition-fast;

    svg {
      width: 12px;
      height: 12px;
    }

    &:hover:not(:disabled) {
      opacity: 1;
      background-color: var(--color-primary-alpha-900);
      color: var(--color-primary);
    }

    &:disabled {
      opacity: .3;
      cursor: default;
    }
  }
}

.saveRow {
  flex: none;
  margin: 0 10px 8px;

  input {
    width: 100%;
    box-sizing: border-box;
  }
}

// 复用项目全局 .scroll 滚动条定义（index.less:440）
.scrollBox {
  flex: 1;
  min-height: 0;
  overflow: auto;

  &::-webkit-scrollbar {
    width: 6px;
    height: 6px;
    background-color: rgba(0, 0, 0, 0);
  }
  &::-webkit-scrollbar-track {
    background-color: var(--color-primary-light-100-alpha-800);
    border-radius: 3px;
  }
  &::-webkit-scrollbar-thumb {
    border-radius: 3px;
    background-color: var(--color-primary-alpha-600);
    transition: background-color .4s ease;
  }
  &::-webkit-scrollbar-thumb:hover {
    border-radius: 3px;
    background-color: var(--color-primary-alpha-400);
    transition: background-color .4s ease;
  }
}

.list {
  list-style: none;
  margin: 0;
  padding: 0 6px 6px;
  position: relative;

  .spacer {
    height: 0;
    margin: 0;
    padding: 0;
    pointer-events: none;
  }

  .listItem {
    display: flex;
    flex-flow: row nowrap;
    align-items: center;
    gap: 8px;
    height: 46px;
    padding: 0 10px;
    border-radius: 4px;
    font-size: 12px;
    cursor: pointer;
    background-color: var(--color-content-background);
    transition: transform .15s ease, background-color @transition-fast;
    will-change: transform;
    touch-action: none;

    &:hover {
      background-color: var(--color-primary-alpha-900);

      .listTime {
        display: none;
      }
      .listRemove {
        display: flex;
      }
    }

    &.active {
      color: var(--color-primary);
    }

    // 拖动中的行：抬升、无过渡（跟手）
    &.dragging {
      z-index: 3;
      transition: none;
      background-color: var(--color-primary-alpha-900);
      box-shadow: 0 2px 8px rgba(0, 0, 0, .25);
      cursor: grabbing;
    }

    // 被让位的行：有过渡，形成实时让位动画
    &.shifting {
      z-index: 1;
    }

    .dragHandle {
      flex: none;
      display: flex;
      justify-content: center;
      align-items: center;
      width: 12px;
      height: 20px;
      cursor: grab;
      opacity: .35;

      &:hover {
        opacity: .8;
      }

      svg {
        width: 12px;
        height: 12px;
      }
    }

    .listIndex {
      flex: none;
      min-width: 1.6em;
      width: auto;
      text-align: right;
      opacity: .4;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }

    .listPic {
      display: block;
      flex: none;
      width: 32px;
      height: 32px;
      border-radius: 4px;
      object-fit: cover;
      background-color: var(--color-primary-alpha-900);
    }

    .listInfo {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-flow: column nowrap;
      gap: 2px;
    }

    .listNameRow {
      display: flex;
      flex-flow: row nowrap;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }

    .listName {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .listQualityBadge {
      flex: none;
      padding: 1px 3px;
      font-size: 10px;
      font-weight: 600;
      line-height: 1.2;
      background-color: transparent;
    }

    .listSinger {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      opacity: .6;
      font-size: 11px;
    }

    .listTime {
      flex: none;
      margin-left: auto;
      opacity: .5;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }

    .listRemove {
      flex: none;
      display: none;
      justify-content: center;
      align-items: center;
      margin-left: auto;
      width: 20px;
      height: 20px;
      padding: 0;
      border: none;
      border-radius: 50%;
      background-color: transparent;
      color: inherit;
      cursor: pointer;
      opacity: .55;

      &:hover {
        opacity: 1;
        background-color: var(--color-primary-alpha-900);
      }

      svg {
        width: 14px;
        height: 14px;
      }
    }
  }
}

.empty {
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 12px 6px;
  text-align: center;
  font-size: 12px;
  opacity: .6;
}
</style>

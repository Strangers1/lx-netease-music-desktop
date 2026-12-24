<template>
  <component
    :is="containerEl"
    ref="dom_scrollContainer"
    :class="containerClass"
    tabindex="0"
    style="outline: none; height: 100%; overflow-y: auto; position: relative; display: block; contain: strict;"
  >
    <component :is="contentEl" :class="contentClass" :style="contentStyle">
      <div v-for="item in views" :key="item.key" :style="item.style">
        <slot name="default" v-bind="{ item: item.item, index: item.index }" />
      </div>
    </component>
    <slot name="footer" />
  </component>
</template>

<script>
import {
  computed,
  ref,
  nextTick,
  watch,
  onMounted,
  onBeforeUnmount,
} from 'vue'

/**
 * 生成防抖函数
 * @param {*} fn
 * @param {*} delay
 */
export const debounce = (fn, delay = 100) => {
  let timer = null
  let _args = null
  return function(...args) {
    _args = args
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn.apply(this, _args)
    }, delay)
  }
}

const easeInOutQuad = (t, b, c, d) => {
  t /= d / 2
  if (t < 1) return (c / 2) * t * t + b
  t--
  return (-c / 2) * (t * (t - 2) - 1) + b
}
const handleScroll = (element, to, duration = 300, callback = () => {}, onCancel = () => {}) => {
  if (!element) { callback(); return }
  const start = element.scrollTop || element.scrollY || 0
  let cancel = false
  let timer = null
  let cancelCallback = null
  if (to > start) {
    let maxScrollTop = element.scrollHeight - element.clientHeight
    if (to > maxScrollTop) to = maxScrollTop
  } else if (to < start) {
    if (to < 0) to = 0
  } else { callback(); return }
  const change = to - start
  const increment = 10
  if (!change) { callback(); return }

  let currentTime = 0
  let val

  const animateScroll = () => {
    timer = null
    if (cancel) {
      cancelCallback?.()
      onCancel()
      return
    }
    currentTime += increment
    val = parseInt(easeInOutQuad(currentTime, start, change, duration))
    if (element.scrollTo) {
      element.scrollTo(0, val)
    } else {
      element.scrollTop = val
    }
    if (currentTime < duration) {
      timer = window.setTimeout(animateScroll, increment)
    } else {
      callback()
    }
  }
  animateScroll()
  return (callback) => {
    if (cancel || timer == null) return
    cancelCallback = typeof callback === 'function' ? callback : null
    cancel = true
    window.clearTimeout(timer)
    timer = null
    // 立即结束并通知调用方，避免卸载后仍执行回调或残留定时器
    cancelCallback?.()
    onCancel()
  }
}

export default {
  name: 'VirtualizedList',
  props: {
    containerEl: {
      type: String,
      default: 'div',
    },
    containerClass: {
      type: String,
      default: 'virtualized-list',
    },
    contentEl: {
      type: String,
      default: 'div',
    },
    contentClass: {
      type: String,
      default: 'virtualized-list-content',
    },
    itemHeight: {
      type: Number,
      required: true,
    },
    keyName: {
      type: String,
      required: true,
    },
    list: {
      type: Array,
      required: true,
    },
  },
  emits: ['scroll', 'visible-change'],
  setup(props, { emit }) {
    const views = ref([])
    const dom_scrollContainer = ref(null)
    let isListScrolling = false
    const isListScrollingRef = ref(false)
    let startIndex = -1
    let endIndex = -1
    let scrollTop = -1
    let cachedList = []
    let cancelScroll = null
    let isAutoScrolling = false
    let scrollToValue = 0
    let updateRaf = null
    let resizeTimer = null
    let stopScrollTimer = null
    let isUnmounted = false

    const createList = (startIndex, endIndex) => {
      const cache = cachedList.slice(startIndex, endIndex)
      const list = props.list.slice(startIndex, endIndex).map((item, i) => {
        if (cache[i]) return cache[i]
        const top = (startIndex + i) * props.itemHeight
        const index = startIndex + i
        return cachedList[index] = {
          item,
          top,
          style: { position: 'absolute', left: 0, right: 0, top: top + 'px', height: props.itemHeight + 'px' },
          index,
          key: item[props.keyName],
        }
      })
      return list
    }

    const scheduleViewsUpdate = (startRenderIndex, endRenderIndex) => {
      if (isUnmounted) return
      if (updateRaf != null) window.cancelAnimationFrame(updateRaf)
      updateRaf = window.requestAnimationFrame(() => {
        updateRaf = null
        if (isUnmounted) return
        views.value = createList(startRenderIndex, endRenderIndex)
      })
    }

    const updateView = (currentScrollTop) => {
      const container = dom_scrollContainer.value
      if (!container || isUnmounted) return
      if (currentScrollTop == null) currentScrollTop = container.scrollTop
      const itemHeight = props.itemHeight
      const currentStartIndex = Math.floor(currentScrollTop / itemHeight)
      const scrollContainerHeight = container.clientHeight
      const currentEndIndex = currentStartIndex + Math.ceil(scrollContainerHeight / itemHeight)
      const continuous = currentStartIndex <= endIndex && currentEndIndex >= startIndex
      const currentStartRenderIndex = Math.max(currentStartIndex, 0)
      const currentEndRenderIndex = currentEndIndex + 1
      if (continuous) {
        if (currentScrollTop == scrollTop && endIndex >= currentEndIndex) return
      }
      scheduleViewsUpdate(currentStartRenderIndex, currentEndRenderIndex)
      startIndex = currentStartIndex
      endIndex = currentEndIndex
      scrollTop = currentScrollTop
      emit('visible-change', {
        startIndex: Math.max(currentStartIndex, 0),
        endIndex: Math.min(currentEndIndex + 1, props.list.length),
      })
    }

    const setStopScrollStatus = () => {
      if (stopScrollTimer != null) window.clearTimeout(stopScrollTimer)
      stopScrollTimer = window.setTimeout(() => {
        stopScrollTimer = null
        isListScrolling = false
        isListScrollingRef.value = false
      }, 200)
    }
    const onScroll = event => {
      if (!isListScrolling) isListScrolling = isListScrollingRef.value = true
      setStopScrollStatus()

      const container = dom_scrollContainer.value
      if (!container) return
      const currentScrollTop = container.scrollTop
      if (Math.abs(currentScrollTop - scrollTop) > props.itemHeight * 0.6) {
        updateView(currentScrollTop)
      }
      emit('scroll', event)
    }

    const scrollTo = (scrollTop, animate = false, onScrollEnd) => {
      const getScrollContainer = () => {
        return isUnmounted ? null : dom_scrollContainer.value
      }
      if (!getScrollContainer()) return
      if (onScrollEnd) {
        void new Promise(resolve => {
          if (cancelScroll) {
            cancelScroll(resolve)
          } else {
            resolve()
          }
        }).then(() => {
          const container = getScrollContainer()
          if (!container) {
            onScrollEnd('canceled')
            return
          }
          if (animate) {
            isAutoScrolling = true
            scrollToValue = scrollTop
            cancelScroll = handleScroll(container, scrollTop, 300, () => {
              cancelScroll = null
              isAutoScrolling = false
              if (!isUnmounted) onScrollEnd(true)
            }, () => {
              cancelScroll = null
              isAutoScrolling = false
              if (!isUnmounted) onScrollEnd('canceled')
            })
          } else {
            container.scrollTop = scrollTop
          }
        })
      } else {
        const container = getScrollContainer()
        container?.scrollTo({
          top: scrollTop,
          behavior: animate ? 'smooth' : 'instant',
        })
      }
    }

    const scrollToIndex = (index, offset = 0, animate = false, onScrollEnd) => {
      scrollTo(Math.max(index * props.itemHeight + offset, 0), animate, onScrollEnd)
    }

    const getScrollTop = () => {
      return isAutoScrolling ? scrollToValue : (dom_scrollContainer.value?.scrollTop ?? 0)
    }

    const handleResize = () => {
      if (resizeTimer != null) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null
        updateView()
      }, 100)
    }

    const contentStyle = computed(() => {
      const style = {
        display: 'block',
        height: props.list.length * props.itemHeight + 'px',
      }
      if (isListScrollingRef.value) style['pointer-events'] = 'none'
      return style
    })

    const handleReset = list => {
      cachedList = Array(list.length)
      startIndex = -1
      endIndex = -1
      if (cachedList.length) {
        void nextTick(() => {
          if (isUnmounted) return
          updateView()
        })
      } else {
        views.value = []
        emit('visible-change', { startIndex: 0, endIndex: 0 })
      }
    }
    watch(() => props.itemHeight, () => {
      handleReset(props.list)
    })
    watch(() => props.list, (list) => {
      handleReset(list)
    })

    onMounted(() => {
      dom_scrollContainer.value.addEventListener('scroll', onScroll, {
        capture: false,
        passive: true,
      })
      cachedList = Array(props.list.length)
      startIndex = -1
      endIndex = -1

      if (props.list.length) {
        void nextTick(() => {
          if (isUnmounted) return
          updateView()
        })
      }
      window.addEventListener('resize', handleResize)
    })
    onBeforeUnmount(() => {
      isUnmounted = true
      dom_scrollContainer.value?.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', handleResize)
      if (updateRaf != null) {
        window.cancelAnimationFrame(updateRaf)
        updateRaf = null
      }
      if (resizeTimer != null) {
        window.clearTimeout(resizeTimer)
        resizeTimer = null
      }
      if (stopScrollTimer != null) {
        window.clearTimeout(stopScrollTimer)
        stopScrollTimer = null
      }
      if (cancelScroll) {
        cancelScroll()
        cancelScroll = null
      }
    })

    return {
      views,
      dom_scrollContainer,
      contentStyle,
      scrollTo,
      scrollToIndex,
      getScrollTop,
    }
  },
}
</script>

// 路由页面按需加载：首屏只加载搜索页，减少 renderer.js 初始解析与执行成本
import { createRouter, createWebHashHistory } from 'vue-router'


const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/search',
      name: 'Search',
      component: async() => import('./views/Search/index.vue'),
      meta: {
        name: 'Search',
      },
    },
    {
      path: '/songList/list',
      name: 'SongList',
      component: async() => import('./views/songList/List/index.vue'),
      meta: {
        name: 'SongList',
      },
    },
    {
      path: '/songList/detail',
      name: 'SongListDetail',
      component: async() => import('./views/songList/Detail/index.vue'),
      meta: {
        name: 'SongList',
      },
    },
    {
      path: '/leaderboard',
      name: 'Leaderboard',
      component: async() => import('./views/Leaderboard/index.vue'),
      meta: {
        name: 'Leaderboard',
      },
    },
    {
      path: '/netease/playlists',
      name: 'NeteasePlaylists',
      component: async() => import('./views/Netease/MyPlaylists.vue'),
      meta: {
        name: 'NeteasePlaylists',
      },
    },
    {
      path: '/netease/daily',
      name: 'NeteaseDaily',
      component: async() => import('./views/Netease/Daily.vue'),
      meta: {
        name: 'NeteaseDaily',
      },
    },
    {
      path: '/netease/followed-artists',
      name: 'NeteaseFollowedArtists',
      component: async() => import('./views/Netease/FollowedArtists.vue'),
      meta: {
        name: 'NeteaseFollowedArtists',
      },
    },
    {
      path: '/netease/subscribed-albums',
      name: 'NeteaseSubscribedAlbums',
      component: async() => import('./views/Netease/SubscribedAlbums.vue'),
      meta: {
        name: 'NeteaseSubscribedAlbums',
      },
    },
    {
      path: '/netease/artist',
      name: 'NeteaseArtistDetail',
      component: async() => import('./views/Netease/ArtistDetail.vue'),
      meta: {
        name: 'NeteaseArtistDetail',
      },
    },
    {
      path: '/netease/album',
      name: 'NeteaseAlbumDetail',
      component: async() => import('./views/Netease/AlbumDetail.vue'),
      meta: {
        name: 'NeteaseAlbumDetail',
      },
    },
    {
      path: '/list',
      name: 'List',
      component: async() => import('./views/List/index.vue'),
      meta: {
        name: 'List',
      },
    },
    {
      path: '/download',
      name: 'Download',
      component: async() => import('./views/Download/index.vue'),
      meta: {
        name: 'Download',
      },
    },
    {
      path: '/setting',
      name: 'Setting',
      component: async() => import('./views/Setting/index.vue'),
      meta: {
        name: 'Setting',
      },
    },
    { path: '/:pathMatch(.*)*', redirect: '/search' },
  ],
  linkActiveClass: 'active-link',
  linkExactActiveClass: 'exact-active-link',
})


export default router

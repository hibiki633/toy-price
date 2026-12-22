type TabValue = 'index' | 'search' | 'profile';

const TAB_ROUTES: Record<TabValue, string> = {
  index: '/pages/index/index',
  search: '/pages/search/index',
  profile: '/pages/profile/index',
};

const ROUTE_TO_TAB: Record<string, TabValue> = {
  'pages/index/index': 'index',
  'pages/search/index': 'search',
  'pages/profile/index': 'profile',
};

function isTabValue(value: unknown): value is TabValue {
  return value === 'index' || value === 'search' || value === 'profile';
}

Component({
  data: {
    value: 'index' as TabValue,
  },

  lifetimes: {
    attached() {
      const pages = getCurrentPages();
      const currentRoute = (pages[pages.length - 1]?.route ?? '').replace(/^\//, '');
      const matchedTab = ROUTE_TO_TAB[currentRoute];
      if (matchedTab && matchedTab !== this.data.value) {
        this.setData({ value: matchedTab });
      }
    },
  },

  methods: {
    onChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const nextValue = e.detail?.value;
      if (!isTabValue(nextValue) || nextValue === this.data.value) {
        return;
      }
      wx.switchTab({ url: TAB_ROUTES[nextValue] });
    },
  },
});

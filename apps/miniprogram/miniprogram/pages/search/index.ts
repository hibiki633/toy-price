import { request } from '../../utils/request';
import { formatPremiumText, formatYuan } from '../../utils/format';
import type { PaginatedResponse, ProductSummaryDto, SortOrder } from '../../utils/types';

const HISTORY_KEY = 'toy_price_search_history';

interface SearchItemView extends ProductSummaryDto {
  lowestPriceText: string;
  premiumText: string;
  isDiscount: boolean;
}

Page({
  data: {
    keyword: '',
    sort: 'RELEVANCE' as SortOrder,
    loading: false,
    searched: false,
    history: [] as string[],
    results: [] as SearchItemView[],
  },

  onLoad() {
    const saved = wx.getStorageSync(HISTORY_KEY);
    if (Array.isArray(saved)) {
      this.setData({ history: saved.slice(0, 8) });
    }
  },

  onShow() {
    const tabBar = this.getTabBar?.();
    if (tabBar && typeof tabBar.setData === 'function') {
      tabBar.setData({ value: 'search' });
    }
  },

  onKeywordChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ keyword: e.detail.value });
  },

  onSearchSubmit() {
    const kw = this.data.keyword.trim();
    if (kw) {
      const nextHistory = [kw, ...this.data.history.filter((h) => h !== kw)].slice(0, 8);
      this.setData({ history: nextHistory });
      wx.setStorageSync(HISTORY_KEY, nextHistory);
    }
    void this.runSearch();
  },

  onTapHistory(e: WechatMiniprogram.TouchEvent) {
    const { keyword } = e.currentTarget.dataset as { keyword: string };
    this.setData({ keyword });
    void this.runSearch();
  },

  onClearHistory() {
    this.setData({ history: [] });
    wx.removeStorageSync(HISTORY_KEY);
  },

  onChangeSort(e: WechatMiniprogram.TouchEvent) {
    const { sort } = e.currentTarget.dataset as { sort: SortOrder };
    this.setData({ sort });
    if (this.data.searched) {
      void this.runSearch();
    }
  },

  onTapProduct(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },

  async runSearch() {
    this.setData({ loading: true, searched: true });
    try {
      const kw = encodeURIComponent(this.data.keyword.trim());
      const res = await request<PaginatedResponse<ProductSummaryDto>>({
        url: `/products?keyword=${kw}&sort=${this.data.sort}&page=1&pageSize=20`,
      });
      const results: SearchItemView[] = res.items.map((item) => ({
        ...item,
        lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        premiumText: formatPremiumText(item.premiumRatePercent),
        isDiscount: (item.premiumRatePercent ?? 0) < 0,
      }));
      this.setData({ results });
    } catch (err) {
      wx.showToast({
        title: err instanceof Error ? err.message : '搜索失败',
        icon: 'none',
      });
    } finally {
      this.setData({ loading: false });
    }
  },
});

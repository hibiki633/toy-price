import { request } from '../../utils/request';
import { formatPremiumText, formatReleaseDate, formatYuan } from '../../utils/format';
import type { PaginatedResponse, ProductSummaryDto, SortOrder } from '../../utils/types';

const HISTORY_KEY = 'toy_price_search_history';
const PAGE_SIZE = 20;

interface SearchItemView extends ProductSummaryDto {
  releaseDateText: string;
  lowestPriceText: string;
  premiumText: string;
  isDiscount: boolean;
}

Page({
  requestToken: 0,

  data: {
    keyword: '',
    sort: 'RELEVANCE' as SortOrder,
    loading: false,
    loadingMore: false,
    page: 1,
    hasMore: false,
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

  onReachBottom() {
    if (!this.data.searched || !this.data.hasMore || this.data.loading || this.data.loadingMore) {
      return;
    }
    void this.runSearch(this.data.page + 1, true);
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
    this.setData({ page: 1, hasMore: false, loadingMore: false });
    void this.runSearch(1, false);
  },

  onTapHistory(e: WechatMiniprogram.TouchEvent) {
    const { keyword } = e.currentTarget.dataset as { keyword: string };
    this.setData({ keyword, page: 1, hasMore: false, loadingMore: false });
    void this.runSearch(1, false);
  },

  onClearHistory() {
    this.setData({ history: [] });
    wx.removeStorageSync(HISTORY_KEY);
  },

  onChangeSort(e: WechatMiniprogram.TouchEvent) {
    const { sort } = e.currentTarget.dataset as { sort: SortOrder };
    this.setData({ sort, page: 1, hasMore: false, loadingMore: false });
    if (this.data.searched) {
      void this.runSearch(1, false);
    }
  },

  onTapProduct(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },

  async runSearch(targetPage = 1, append = false) {
    const token = ++this.requestToken;
    if (append) {
      this.setData({ loadingMore: true });
    } else {
      this.setData({
        loading: true,
        loadingMore: false,
        searched: true,
        page: 1,
        hasMore: false,
      });
    }

    try {
      const kw = encodeURIComponent(this.data.keyword.trim());
      const res = await request<PaginatedResponse<ProductSummaryDto>>({
        url: `/products?keyword=${kw}&sort=${this.data.sort}&page=${targetPage}&pageSize=${PAGE_SIZE}`,
      });
      if (token !== this.requestToken) return;

      const mapped: SearchItemView[] = res.items.map((item) => ({
        ...item,
        releaseDateText: formatReleaseDate(item.releaseDate),
        lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        premiumText: formatPremiumText(item.premiumRatePercent),
        isDiscount: (item.premiumRatePercent ?? 0) < 0,
      }));

      let results = mapped;
      if (append) {
        const existingIds = new Set(this.data.results.map((item) => item.id));
        results = [...this.data.results, ...mapped.filter((item) => !existingIds.has(item.id))];
      }

      this.setData({
        results,
        page: targetPage,
        hasMore: Boolean(res.hasMore),
      });
    } catch (err) {
      if (token !== this.requestToken) return;
      wx.showToast({
        title: err instanceof Error ? err.message : '搜索失败',
        icon: 'none',
      });
    } finally {
      if (token === this.requestToken) {
        this.setData(append ? { loadingMore: false } : { loading: false });
      }
    }
  },
});

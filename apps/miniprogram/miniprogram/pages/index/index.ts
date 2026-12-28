import { request } from '../../utils/request';
import {
  CATEGORY_LABELS,
  formatPremiumText,
  formatReleaseDate,
  formatYuan,
} from '../../utils/format';
import type { PaginatedResponse, ProductSummaryDto } from '../../utils/types';

const PAGE_SIZE = 20;

interface ProductCardView extends ProductSummaryDto {
  categoryLabel: string;
  releaseDateText: string;
  lowestPriceText: string;
  officialPriceText: string;
  premiumText: string;
  isDiscount: boolean;
}

Page({
  requestToken: 0,

  data: {
    activeCategory: 'ALL',
    loading: false,
    loadingMore: false,
    page: 1,
    hasMore: false,
    errorMessage: '',
    products: [] as ProductCardView[],
  },

  onLoad() {
    void this.loadProducts(1, false);
  },

  onShow() {
    const tabBar = this.getTabBar?.();
    if (tabBar && typeof tabBar.setData === 'function') {
      tabBar.setData({ value: 'index' });
    }
  },

  onPullDownRefresh() {
    this.setData({ page: 1, hasMore: false, loadingMore: false });
    void this.loadProducts(1, false).finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading || this.data.loadingMore) {
      return;
    }
    void this.loadProducts(this.data.page + 1, true);
  },

  onCategoryChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const category = e.detail.value;
    this.setData({ activeCategory: category, page: 1, hasMore: false, loadingMore: false });
    void this.loadProducts(1, false);
  },

  onTapSearch() {
    wx.switchTab({ url: '/pages/search/index' });
  },

  onTapProduct(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },

  async loadProducts(targetPage = 1, append = false) {
    const token = ++this.requestToken;
    if (append) {
      this.setData({ loadingMore: true });
    } else {
      this.setData({
        loading: true,
        loadingMore: false,
        errorMessage: '',
        page: 1,
        hasMore: false,
      });
    }

    try {
      const categoryQuery =
        this.data.activeCategory === 'ALL' ? '' : `&category=${this.data.activeCategory}`;
      const res = await request<PaginatedResponse<ProductSummaryDto>>({
        url: `/products?page=${targetPage}&pageSize=${PAGE_SIZE}${categoryQuery}`,
      });
      if (token !== this.requestToken) return;

      const mapped: ProductCardView[] = res.items.map((item) => ({
        ...item,
        categoryLabel: CATEGORY_LABELS[item.category],
        releaseDateText: formatReleaseDate(item.releaseDate),
        lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        officialPriceText: formatYuan(item.officialPriceCents),
        premiumText: formatPremiumText(item.premiumRatePercent),
        isDiscount: (item.premiumRatePercent ?? 0) < 0,
      }));

      let products = mapped;
      if (append) {
        const existingIds = new Set(this.data.products.map((item) => item.id));
        products = [...this.data.products, ...mapped.filter((item) => !existingIds.has(item.id))];
      }

      this.setData({
        products,
        page: targetPage,
        hasMore: Boolean(res.hasMore),
      });
    } catch (err) {
      if (token !== this.requestToken) return;
      const message = err instanceof Error ? err.message : '加载失败';
      if (append) {
        wx.showToast({ title: message, icon: 'none' });
      } else {
        this.setData({ errorMessage: message, products: [], page: 1, hasMore: false });
      }
    } finally {
      if (token === this.requestToken) {
        this.setData(append ? { loadingMore: false } : { loading: false });
      }
    }
  },
});

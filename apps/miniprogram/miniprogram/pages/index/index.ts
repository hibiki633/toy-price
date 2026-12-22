import { request } from '../../utils/request';
import { CATEGORY_LABELS, formatPremiumText, formatYuan } from '../../utils/format';
import type { PaginatedResponse, ProductSummaryDto } from '../../utils/types';

interface ProductCardView extends ProductSummaryDto {
  categoryLabel: string;
  lowestPriceText: string;
  officialPriceText: string;
  premiumText: string;
  isDiscount: boolean;
}

Page({
  data: {
    activeCategory: 'ALL',
    loading: false,
    errorMessage: '',
    products: [] as ProductCardView[],
  },

  onLoad() {
    void this.loadProducts();
  },

  onShow() {
    const tabBar = this.getTabBar?.();
    if (tabBar && typeof tabBar.setData === 'function') {
      tabBar.setData({ value: 'index' });
    }
  },

  onPullDownRefresh() {
    void this.loadProducts().finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  onCategoryChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const category = e.detail.value;
    this.setData({ activeCategory: category });
    void this.loadProducts();
  },

  onTapSearch() {
    wx.switchTab({ url: '/pages/search/index' });
  },

  onTapProduct(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },

  async loadProducts() {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const categoryQuery =
        this.data.activeCategory === 'ALL' ? '' : `&category=${this.data.activeCategory}`;
      const res = await request<PaginatedResponse<ProductSummaryDto>>({
        url: `/products?page=1&pageSize=20${categoryQuery}`,
      });

      const products: ProductCardView[] = res.items.map((item) => ({
        ...item,
        categoryLabel: CATEGORY_LABELS[item.category],
        lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        officialPriceText: formatYuan(item.officialPriceCents),
        premiumText: formatPremiumText(item.premiumRatePercent),
        isDiscount: (item.premiumRatePercent ?? 0) < 0,
      }));

      this.setData({ products });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载失败';
      this.setData({ errorMessage: message, products: [] });
    } finally {
      this.setData({ loading: false });
    }
  },
});

import {
  clearAuth,
  getAccessToken,
  getStoredUser,
  loginWithWechat,
  type AuthUser,
} from '../../utils/auth';
import { request } from '../../utils/request';
import { formatYuan } from '../../utils/format';
import type { PriceAlertDto, ProductSummaryDto } from '../../utils/types';

interface FavoriteView extends ProductSummaryDto {
  lowestPriceText: string;
}

interface AlertView extends PriceAlertDto {
  targetPriceText: string;
}

Page({
  data: {
    activeTab: 'favorites',
    loading: false,
    loggingIn: false,
    loggedIn: false,
    user: null as AuthUser | null,
    favorites: [] as FavoriteView[],
    alerts: [] as AlertView[],
  },

  onShow() {
    const tabBar = this.getTabBar?.();
    if (tabBar && typeof tabBar.setData === 'function') {
      tabBar.setData({ value: 'profile' });
    }
    const token = getAccessToken();
    const user = getStoredUser();
    this.setData({ loggedIn: Boolean(token), user });
    if (token) {
      void this.loadData();
    } else {
      this.setData({ favorites: [], alerts: [] });
    }
  },

  onTabChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ activeTab: e.detail.value });
  },

  async onLogin() {
    if (this.data.loggingIn) return;
    this.setData({ loggingIn: true });
    try {
      const res = await loginWithWechat();
      this.setData({ loggedIn: true, user: res.user });
      wx.showToast({ title: '登录成功', icon: 'success' });
      void this.loadData();
    } catch (err) {
      wx.showToast({
        title: err instanceof Error ? err.message : '登录失败',
        icon: 'none',
      });
    } finally {
      this.setData({ loggingIn: false });
    }
  },

  onLogout() {
    clearAuth();
    this.setData({ loggedIn: false, user: null, favorites: [], alerts: [] });
    wx.showToast({ title: '已退出登录', icon: 'none' });
  },

  async loadData() {
    this.setData({ loading: true });
    try {
      const [favorites, alerts] = await Promise.all([
        request<ProductSummaryDto[]>({ url: '/me/favorites' }),
        request<PriceAlertDto[]>({ url: '/me/price-alerts' }),
      ]);

      this.setData({
        favorites: favorites.map((item) => ({
          ...item,
          lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        })),
        alerts: alerts.map((item) => ({
          ...item,
          targetPriceText: formatYuan(item.targetCnyPriceCents),
        })),
      });
    } catch {
      this.setData({
        loggedIn: Boolean(getAccessToken()),
        favorites: [],
        alerts: [],
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  onTapProduct(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    wx.navigateTo({ url: `/pages/detail/index?id=${id}` });
  },

  async onDeleteAlert(e: WechatMiniprogram.TouchEvent) {
    const { id } = e.currentTarget.dataset as { id: string };
    try {
      await request({ url: `/me/price-alerts/${id}`, method: 'DELETE' });
      this.setData({ alerts: this.data.alerts.filter((a) => a.id !== id) });
      wx.showToast({ title: '已删除提醒', icon: 'none' });
    } catch (err) {
      wx.showToast({
        title: err instanceof Error ? err.message : '删除失败',
        icon: 'none',
      });
    }
  },
});

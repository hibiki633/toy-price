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

type SettledResult<T> = { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown };

function settle<T>(promise: Promise<T>): Promise<SettledResult<T>> {
  return promise.then(
    (value): SettledResult<T> => ({ status: 'fulfilled', value }),
    (reason: unknown): SettledResult<T> => ({ status: 'rejected', reason }),
  );
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed) return trimmed;
  }
  return fallback;
}

Page({
  loadToken: 0,
  isUnloaded: false,

  data: {
    activeTab: 'favorites',
    loading: false,
    loggingIn: false,
    loggedIn: false,
    user: null as AuthUser | null,
    favorites: [] as FavoriteView[],
    alerts: [] as AlertView[],
    favoritesError: '',
    alertsError: '',
  },

  onShow() {
    this.isUnloaded = false;
    const tabBar = this.getTabBar?.();
    if (tabBar && typeof tabBar.setData === 'function') {
      tabBar.setData({ value: 'profile' });
    }
    const token = getAccessToken();
    const user = getStoredUser();
    if (token) {
      this.setData({ loggedIn: true, user });
      void this.loadData();
    } else {
      this.loadToken += 1;
      this.setData({
        loggedIn: false,
        user: null,
        loading: false,
        favorites: [],
        alerts: [],
        favoritesError: '',
        alertsError: '',
      });
    }
  },

  onUnload() {
    this.isUnloaded = true;
    this.loadToken += 1;
  },

  onTabChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ activeTab: e.detail.value });
  },

  async onLogin() {
    if (this.data.loggingIn) return;
    this.setData({ loggingIn: true });
    try {
      const res = await loginWithWechat();
      if (this.isUnloaded) return;
      this.setData({
        loggedIn: true,
        user: res.user,
        favoritesError: '',
        alertsError: '',
      });
      wx.showToast({ title: '登录成功', icon: 'success' });
      void this.loadData();
    } catch (err) {
      if (this.isUnloaded) return;
      wx.showToast({
        title: extractErrorMessage(err, '登录失败'),
        icon: 'none',
      });
    } finally {
      if (!this.isUnloaded) {
        this.setData({ loggingIn: false });
      }
    }
  },

  onLogout() {
    this.loadToken += 1;
    clearAuth();
    this.setData({
      loggedIn: false,
      user: null,
      loading: false,
      favorites: [],
      alerts: [],
      favoritesError: '',
      alertsError: '',
    });
    wx.showToast({ title: '已退出登录', icon: 'none' });
  },

  onRetryLoad() {
    if (this.data.loading) return;
    if (!getAccessToken()) {
      this.loadToken += 1;
      this.setData({
        loggedIn: false,
        user: null,
        favorites: [],
        alerts: [],
        favoritesError: '',
        alertsError: '',
      });
      wx.showToast({ title: '请先登录后再试', icon: 'none' });
      return;
    }
    void this.loadData();
  },

  async loadData() {
    const requestToken = ++this.loadToken;
    this.setData({
      loading: true,
      favoritesError: '',
      alertsError: '',
    });

    try {
      const [favoritesResult, alertsResult] = await Promise.all([
        settle(request<ProductSummaryDto[]>({ url: '/me/favorites' })),
        settle(request<PriceAlertDto[]>({ url: '/me/price-alerts' })),
      ]);

      if (this.isUnloaded || requestToken !== this.loadToken) return;

      if (!getAccessToken()) {
        this.setData({
          loggedIn: false,
          user: null,
          favorites: [],
          alerts: [],
          favoritesError: '',
          alertsError: '',
        });
        wx.showToast({ title: '登录已过期，请重新登录', icon: 'none' });
        return;
      }

      const nextData: Record<string, unknown> = { loggedIn: true };
      let favoritesError = '';
      let alertsError = '';

      if (favoritesResult.status === 'fulfilled') {
        nextData['favorites'] = favoritesResult.value.map((item) => ({
          ...item,
          lowestPriceText: formatYuan(item.lowestCnyPriceCents),
        }));
        nextData['favoritesError'] = '';
      } else {
        favoritesError = extractErrorMessage(
          favoritesResult.reason,
          '收藏列表加载失败，请稍后重试',
        );
        nextData['favoritesError'] = favoritesError;
      }

      if (alertsResult.status === 'fulfilled') {
        nextData['alerts'] = alertsResult.value.map((item) => ({
          ...item,
          targetPriceText: formatYuan(item.targetCnyPriceCents),
        }));
        nextData['alertsError'] = '';
      } else {
        alertsError = extractErrorMessage(alertsResult.reason, '降价提醒加载失败，请稍后重试');
        nextData['alertsError'] = alertsError;
      }

      this.setData(nextData);

      if (favoritesError || alertsError) {
        const toastTitle =
          this.data.activeTab === 'alerts'
            ? alertsError || favoritesError
            : favoritesError || alertsError;
        wx.showToast({ title: toastTitle, icon: 'none' });
      }
    } finally {
      if (!this.isUnloaded && requestToken === this.loadToken) {
        this.setData({ loading: false });
      }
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
      if (this.isUnloaded) return;
      this.setData({ alerts: this.data.alerts.filter((a) => a.id !== id) });
      wx.showToast({ title: '已删除提醒', icon: 'none' });
    } catch (err) {
      if (this.isUnloaded) return;
      wx.showToast({
        title: extractErrorMessage(err, '删除失败'),
        icon: 'none',
      });
    }
  },
});

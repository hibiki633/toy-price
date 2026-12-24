import type { ApiResponse } from './types';

const TOKEN_KEY = 'toy_price_access_token';
const USER_KEY = 'toy_price_user';
const REQUEST_TIMEOUT_MS = 10000;

export interface AuthUser {
  id: string;
  nickname: string | null;
  avatarUrl: string | null;
}

interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export function getAccessToken(): string {
  const token = wx.getStorageSync(TOKEN_KEY);
  return typeof token === 'string' ? token : '';
}

export function getStoredUser(): AuthUser | null {
  const user = wx.getStorageSync(USER_KEY) as AuthUser | '';
  return user && typeof user === 'object' ? user : null;
}

export function clearAuth(): void {
  wx.removeStorageSync(TOKEN_KEY);
  wx.removeStorageSync(USER_KEY);
}

export function loginWithWechat(): Promise<LoginResponse> {
  const app = getApp<{ globalData: { apiBaseUrl: string } }>();

  return new Promise<LoginResponse>((resolve, reject) => {
    wx.login({
      success(loginRes) {
        if (!loginRes.code) {
          reject(new Error('未获取到微信登录凭证 code'));
          return;
        }
        wx.request({
          url: `${app.globalData.apiBaseUrl}/auth/wechat-login`,
          method: 'POST',
          data: { code: loginRes.code },
          header: { 'content-type': 'application/json' },
          timeout: REQUEST_TIMEOUT_MS,
          success(res) {
            const rawData: unknown = res.data;
            const body =
              typeof rawData === 'object' && rawData !== null
                ? (rawData as Partial<ApiResponse<LoginResponse>>)
                : null;
            if (
              res.statusCode >= 200 &&
              res.statusCode < 300 &&
              body !== null &&
              body.code === 0 &&
              body.data &&
              typeof body.data.accessToken === 'string'
            ) {
              wx.setStorageSync(TOKEN_KEY, body.data.accessToken);
              wx.setStorageSync(USER_KEY, body.data.user);
              resolve(body.data);
              return;
            }
            const message =
              body && typeof body.message === 'string' && body.message.trim()
                ? body.message
                : `登录失败 (${res.statusCode})`;
            reject(new Error(message));
          },
          fail(err) {
            reject(new Error(err.errMsg || '登录请求失败'));
          },
        });
      },
      fail(err) {
        reject(new Error(err.errMsg || 'wx.login 调用失败'));
      },
    });
  });
}

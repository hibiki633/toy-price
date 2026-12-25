import {
  clearAuth,
  getAccessToken,
  getStoredUser,
  setAuthSession,
  type AuthUser,
} from './auth-storage';
import { request } from './request';

export { clearAuth, getAccessToken, getStoredUser, type AuthUser };

interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export function loginWithWechat(): Promise<LoginResponse> {
  return new Promise<LoginResponse>((resolve, reject) => {
    wx.login({
      success(loginRes) {
        if (!loginRes.code) {
          reject(new Error('未获取到微信登录凭证 code'));
          return;
        }
        void request<LoginResponse>({
          url: '/auth/wechat-login',
          method: 'POST',
          data: { code: loginRes.code },
          withAuth: false,
          fallbackErrorPrefix: '登录失败',
          networkErrorMessage: '登录请求失败',
        })
          .then((data) => {
            if (!data || typeof data.accessToken !== 'string') {
              reject(new Error('登录响应异常'));
              return;
            }
            setAuthSession(data.accessToken, data.user);
            resolve(data);
          })
          .catch((err: unknown) => {
            reject(err instanceof Error ? err : new Error('登录请求失败'));
          });
      },
      fail(err) {
        reject(new Error(err.errMsg || 'wx.login 调用失败'));
      },
    });
  });
}

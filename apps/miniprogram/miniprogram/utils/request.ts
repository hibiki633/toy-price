import { clearAuth, getAccessToken } from './auth';
import type { ApiResponse } from './types';

interface RequestOptions {
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  data?: Record<string, unknown>;
}

export function request<T>(options: RequestOptions): Promise<T> {
  const app = getApp<{ globalData: { apiBaseUrl: string } }>();
  const token = getAccessToken();

  const header: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (token) {
    header['Authorization'] = `Bearer ${token}`;
  }

  return new Promise<T>((resolve, reject) => {
    wx.request({
      url: `${app.globalData.apiBaseUrl}${options.url}`,
      method: options.method ?? 'GET',
      data: options.data,
      header,
      success(res) {
        const body = res.data as ApiResponse<T>;
        if (res.statusCode === 401) {
          clearAuth();
          reject(new Error('请先登录后再操作'));
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 0) {
          resolve(body.data);
          return;
        }
        reject(new Error(body?.message || `请求失败 (${res.statusCode})`));
      },
      fail(err) {
        reject(new Error(err.errMsg || '网络异常，请检查后端服务是否启动'));
      },
    });
  });
}

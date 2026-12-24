import { clearAuth, getAccessToken } from './auth';
import type { ApiResponse } from './types';

const REQUEST_TIMEOUT_MS = 10000;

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
      timeout: REQUEST_TIMEOUT_MS,
      success(res) {
        const rawData: unknown = res.data;
        const body =
          typeof rawData === 'object' && rawData !== null
            ? (rawData as Partial<ApiResponse<T>>)
            : null;
        if (res.statusCode === 401) {
          clearAuth();
          reject(new Error('请先登录后再操作'));
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && body !== null && body.code === 0) {
          resolve(body.data as T);
          return;
        }
        const message =
          body && typeof body.message === 'string' && body.message.trim()
            ? body.message
            : `请求失败 (${res.statusCode})`;
        reject(new Error(message));
      },
      fail(err) {
        reject(new Error(err.errMsg || '网络异常，请检查后端服务是否启动'));
      },
    });
  });
}

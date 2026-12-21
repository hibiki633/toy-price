import type { ApiResponse } from './types';

interface AppGlobalData {
  apiBaseUrl: string;
  devUserId: string;
}

interface RequestOptions {
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  data?: Record<string, unknown>;
}

function getGlobalData(): AppGlobalData {
  const app = getApp<{ globalData: AppGlobalData }>();
  return app.globalData;
}

export function request<T>(options: RequestOptions): Promise<T> {
  const { apiBaseUrl, devUserId } = getGlobalData();

  return new Promise<T>((resolve, reject) => {
    wx.request({
      url: `${apiBaseUrl}${options.url}`,
      method: options.method ?? 'GET',
      data: options.data,
      header: {
        'content-type': 'application/json',
        'x-user-id': devUserId,
      },
      success(res) {
        const body = res.data as ApiResponse<T>;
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

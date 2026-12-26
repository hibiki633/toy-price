import {
  API_PREFIX,
  CLOUD_ENV_ID,
  CLOUD_SERVICE_NAME,
  TRANSPORT_MODE,
  getApiBaseUrl,
} from '../config';
import { clearAuth, getAccessToken } from './auth-storage';
import type { ApiResponse } from './types';

const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const TIMEOUT_ERROR_MESSAGE = '服务唤醒中，请稍后下拉重试';

export type RequestMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface RequestOptions {
  url: string;
  method?: RequestMethod;
  data?: Record<string, unknown>;
  /** 请求超时时间（毫秒），默认 30000ms，支持调用方按需覆盖 */
  timeout?: number;
  /** 是否自动携带 Authorization 令牌并按登录态过期处理 401（默认 true） */
  withAuth?: boolean;
  /** 非 2xx 或业务失败无 message 时的兜底错误前缀（默认 '请求失败'） */
  fallbackErrorPrefix?: string;
  /** 网络/通道调用失败且无 errMsg 时的兜底文案 */
  networkErrorMessage?: string;
}

function isTimeoutMessage(message: string): boolean {
  return /timeout|timed\s*out|time\s*out/i.test(message);
}

function formatTransportErrorMessage(errMsg: unknown, fallback: string): string {
  if (typeof errMsg === 'string') {
    const trimmed = errMsg.trim();
    if (trimmed) {
      return isTimeoutMessage(trimmed) ? TIMEOUT_ERROR_MESSAGE : trimmed;
    }
  }
  return fallback;
}

function normalizeRelativePath(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    return '/';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function appendQueryParams(path: string, data?: Record<string, unknown>): string {
  if (!data) {
    return path;
  }
  const pairs: string[] = [];
  for (const key of Object.keys(data)) {
    const value = data[key];
    if (value === undefined || value === null) {
      continue;
    }
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  if (pairs.length === 0) {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${pairs.join('&')}`;
}

export function buildCloudContainerPath(
  url: string,
  method: RequestMethod = 'GET',
  data?: Record<string, unknown>,
): string {
  const normalizedPrefix = API_PREFIX.replace(/\/+$/, '');
  const normalizedUrl = normalizeRelativePath(url);
  const hasPrefix =
    normalizedUrl === normalizedPrefix ||
    normalizedUrl.startsWith(`${normalizedPrefix}/`) ||
    normalizedUrl.startsWith(`${normalizedPrefix}?`);
  const prefixedPath = hasPrefix ? normalizedUrl : `${normalizedPrefix}${normalizedUrl}`;
  return method === 'GET' ? appendQueryParams(prefixedPath, data) : prefixedPath;
}

function parseApiResponseBody<T>(rawData: unknown): Partial<ApiResponse<T>> | null {
  if (typeof rawData === 'object' && rawData !== null) {
    return rawData as Partial<ApiResponse<T>>;
  }
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Partial<ApiResponse<T>>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function handleTransportResponse<T>(
  statusCode: number,
  rawData: unknown,
  withAuth: boolean,
  fallbackErrorPrefix: string,
  resolve: (value: T) => void,
  reject: (reason: Error) => void,
): void {
  const body = parseApiResponseBody<T>(rawData);
  if (statusCode === 401 && withAuth) {
    clearAuth();
    reject(new Error('请先登录后再操作'));
    return;
  }
  if (statusCode >= 200 && statusCode < 300 && body !== null && body.code === 0) {
    resolve(body.data as T);
    return;
  }
  const message =
    body && typeof body.message === 'string' && body.message.trim()
      ? body.message
      : `${fallbackErrorPrefix} (${statusCode})`;
  reject(new Error(message));
}

export function request<T>(options: RequestOptions): Promise<T> {
  const method: RequestMethod = options.method ?? 'GET';
  const withAuth = options.withAuth ?? true;
  const fallbackErrorPrefix = options.fallbackErrorPrefix ?? '请求失败';
  const timeout =
    typeof options.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0
      ? options.timeout
      : DEFAULT_REQUEST_TIMEOUT_MS;

  const header: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (withAuth) {
    const token = getAccessToken();
    if (token) {
      header['Authorization'] = `Bearer ${token}`;
    }
  }

  if (TRANSPORT_MODE === 'cloudContainer') {
    const cloudHeader: Record<string, string> = {
      ...header,
      'X-WX-SERVICE': CLOUD_SERVICE_NAME,
    };
    const path = buildCloudContainerPath(options.url, method, options.data);
    const networkFallback = options.networkErrorMessage ?? '云托管请求失败，请稍后重试';

    return new Promise<T>((resolve, reject) => {
      if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callContainer !== 'function') {
        reject(new Error('当前微信版本过低，不支持云托管请求，请升级微信后重试'));
        return;
      }

      try {
        wx.cloud.callContainer({
          config: { env: CLOUD_ENV_ID },
          path,
          method,
          ...(method !== 'GET' && options.data !== undefined ? { data: options.data } : {}),
          header: cloudHeader,
          timeout,
          success(res) {
            handleTransportResponse<T>(
              res.statusCode,
              res.data,
              withAuth,
              fallbackErrorPrefix,
              resolve,
              reject,
            );
          },
          fail(err) {
            reject(new Error(formatTransportErrorMessage(err?.errMsg, networkFallback)));
          },
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? formatTransportErrorMessage(err.message, networkFallback)
            : networkFallback;
        reject(new Error(message));
      }
    });
  }

  const app = getApp<{ globalData?: { apiBaseUrl?: string } }>();
  const apiBaseUrl = app?.globalData?.apiBaseUrl || getApiBaseUrl();
  const normalizedUrl = normalizeRelativePath(options.url);
  const networkFallback = options.networkErrorMessage ?? '网络异常，请检查后端服务是否启动';

  return new Promise<T>((resolve, reject) => {
    wx.request({
      url: `${apiBaseUrl}${normalizedUrl}`,
      method,
      data: options.data,
      header,
      timeout,
      success(res) {
        handleTransportResponse<T>(
          res.statusCode,
          res.data,
          withAuth,
          fallbackErrorPrefix,
          resolve,
          reject,
        );
      },
      fail(err) {
        reject(new Error(formatTransportErrorMessage(err?.errMsg, networkFallback)));
      },
    });
  });
}

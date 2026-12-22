/** 默认后端 API 地址（开发者工具本机调试） */
export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:3000/api/v1';

/** 本地存储中覆盖后端 API 地址的 key（供真机局域网联调动态切换） */
export const API_BASE_URL_STORAGE_KEY = 'toy_price_api_base_url';

/**
 * 微信降价提醒订阅消息模板 ID。
 * 需在微信小程序后台配置，并与后端环境变量 WECHAT_SUBSCRIBE_TEMPLATE_ID 保持一致。
 */
export const PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID = '';

/**
 * 获取当前生效的后端 API 基础地址。
 * 优先读取本地 storage 中的 http(s) 地址并去除末尾斜杠，无效或未设置时回退默认值。
 */
export function getApiBaseUrl(): string {
  try {
    const stored: unknown = wx.getStorageSync(API_BASE_URL_STORAGE_KEY);
    if (typeof stored === 'string') {
      const trimmed = stored.trim();
      if (/^https?:\/\/[^/\s]+/i.test(trimmed)) {
        return trimmed.replace(/\/+$/, '');
      }
    }
  } catch {
    // 忽略 storage 读取异常，回退默认地址
  }
  return DEFAULT_API_BASE_URL;
}

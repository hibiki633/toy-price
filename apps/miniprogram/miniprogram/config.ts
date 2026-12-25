/** 请求通道模式：cloudContainer（微信云托管内网通道） | http（传统 HTTPS/本地直连） */
export type TransportMode = 'cloudContainer' | 'http';

/** 当前启用的请求通道，默认走微信云托管 callContainer，切回 'http' 即可恢复原有 wx.request 通道 */
export const TRANSPORT_MODE: TransportMode = 'cloudContainer';

/** 微信云托管环境 ID */
export const CLOUD_ENV_ID = 'prod-d0gtifb5961678fe9';

/** 微信云托管服务名（透传至 X-WX-SERVICE 请求头） */
export const CLOUD_SERVICE_NAME = 'toy-price-api';

/** 后端接口统一前缀（用于 cloudContainer 相对路径拼接） */
export const API_PREFIX = '/api/v1';

/**
 * 默认后端 API 地址。
 * - 当前保留本地开发默认值（供微信开发者工具本机调试）
 * - 提审/发布生产版前，请将此处替换为已备案的 HTTPS 生产域名（例如 https://<your-prod-domain>/api/v1），
 *   并同步在微信小程序后台「开发管理 → 开发设置 → 服务器域名」中配置 request 合法域名。
 */
export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:3000/api/v1';

/** 本地存储中覆盖后端 API 地址的 key（仅在 develop / trial 环境生效，供真机局域网联调动态切换） */
export const API_BASE_URL_STORAGE_KEY = 'toy_price_api_base_url';

/**
 * 微信降价提醒订阅消息模板 ID。
 * - 需在微信小程序管理后台「功能 → 订阅消息」配置真实模板 ID，
 *   并与后端环境变量 WECHAT_SUBSCRIBE_TEMPLATE_ID 保持一致。
 * - 留空时前端会自动跳过订阅授权弹窗，不阻塞降价提醒保存。
 */
export const PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID = '';

function getMiniProgramEnvVersion(): 'develop' | 'trial' | 'release' | 'unknown' {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      const envVersion = wx.getAccountInfoSync()?.miniProgram?.envVersion;
      if (envVersion === 'develop' || envVersion === 'trial' || envVersion === 'release') {
        return envVersion;
      }
    }
  } catch {
    // 忽略运行环境探测异常
  }
  return 'unknown';
}

/**
 * 获取当前生效的后端 API 基础地址。
 * - 仅 develop / trial（开发版 / 体验版）：允许读取本地 storage 中的 http(s) 地址覆盖，便于真机局域网联调
 * - release（正式版）或运行环境未知/探测异常：安全回退（fail-safe），忽略本地 storage 覆盖，始终返回 DEFAULT_API_BASE_URL
 */
export function getApiBaseUrl(): string {
  const defaultUrl = DEFAULT_API_BASE_URL.replace(/\/+$/, '');
  const envVersion = getMiniProgramEnvVersion();
  if (envVersion !== 'develop' && envVersion !== 'trial') {
    return defaultUrl;
  }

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
  return defaultUrl;
}

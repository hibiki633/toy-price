import { CLOUD_ENV_ID, TRANSPORT_MODE, getApiBaseUrl } from './config';

App({
  globalData: {
    apiBaseUrl: getApiBaseUrl(),
  },
  onLaunch() {
    // 令牌由 utils/auth.ts 统一管理
    if (TRANSPORT_MODE === 'cloudContainer') {
      if (typeof wx !== 'undefined' && wx.cloud && typeof wx.cloud.init === 'function') {
        try {
          wx.cloud.init({
            env: CLOUD_ENV_ID,
          });
        } catch {
          // 忽略云托管初始化异常，避免低基础库或测试环境中断启动
        }
      }
    }
  },
});

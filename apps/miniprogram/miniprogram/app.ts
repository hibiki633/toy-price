import { getApiBaseUrl } from './config';

App({
  globalData: {
    apiBaseUrl: getApiBaseUrl(),
  },
  onLaunch() {
    // 令牌由 utils/auth.ts 统一管理
  },
});

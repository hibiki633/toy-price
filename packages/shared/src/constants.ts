import { PlatformCode, ToyCategory } from '@toy-price/api-types';

/** 默认分页大小 */
export const DEFAULT_PAGE_SIZE = 20;

/** 最大分页大小 */
export const MAX_PAGE_SIZE = 50;

/** 默认日元兑人民币参考汇率（二期由汇率服务动态更新） */
export const DEFAULT_JPY_TO_CNY_RATE = 0.048;

/** 平台中文名称映射 */
export const PLATFORM_LABELS: Record<PlatformCode, string> = {
  [PlatformCode.TAOBAO]: '淘宝',
  [PlatformCode.PINDUODUO]: '拼多多',
  [PlatformCode.XIANYU]: '闲鱼',
  [PlatformCode.SURUGAYA]: '骏河屋',
};

/** 首发品类中文名称映射 */
export const CATEGORY_LABELS: Record<ToyCategory, string> = {
  [ToyCategory.GUNDAM]: '高达与拼装模型',
  [ToyCategory.BLIND_BOX]: '盲盒与潮玩',
};

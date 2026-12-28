/** 首发玩具品类 */
export enum ToyCategory {
  /** 高达模型及拼装模型 */
  GUNDAM = 'GUNDAM',
  /** 盲盒及潮流玩具 */
  BLIND_BOX = 'BLIND_BOX',
}

/** 支持的电商与二手平台编码 */
export enum PlatformCode {
  TAOBAO = 'TAOBAO',
  PINDUODUO = 'PINDUODUO',
  XIANYU = 'XIANYU',
  SURUGAYA = 'SURUGAYA',
}

/** 币种 */
export enum CurrencyCode {
  CNY = 'CNY',
  JPY = 'JPY',
}

/** 商品成色状态（预留二手平台支持） */
export enum ItemCondition {
  NEW = 'NEW',
  OPENED = 'OPENED',
  USED = 'USED',
}

/** 微信小程序跳转/引导方式 */
export enum JumpType {
  MINI_PROGRAM = 'MINI_PROGRAM',
  COPY_CODE = 'COPY_CODE',
  H5_LINK = 'H5_LINK',
}

/** 搜索排序方式 */
export enum SortOrder {
  RELEVANCE = 'RELEVANCE',
  PRICE_ASC = 'PRICE_ASC',
  PRICE_DESC = 'PRICE_DESC',
  DISCOUNT_DESC = 'DISCOUNT_DESC',
  /** 巡检/目录稳定排序（createdAt ASC, id ASC，不受 updatedAt 与在售报价变动影响） */
  CREATED_ASC = 'CREATED_ASC',
}

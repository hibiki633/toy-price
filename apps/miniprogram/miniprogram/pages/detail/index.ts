import { PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID } from '../../config';
import { getAccessToken } from '../../utils/auth';
import { request } from '../../utils/request';
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  PLATFORM_LABELS,
  formatOfficialJpyAmount,
  formatOfficialJpyNote,
  formatPremiumText,
  formatReleaseDate,
  formatYuan,
} from '../../utils/format';
import type {
  OfferJumpDto,
  PlatformOfferDto,
  PricePointDto,
  ProductDetailDto,
} from '../../utils/types';

type SubscribeStatus = 'accepted' | 'rejected' | 'skipped';

/**
 * 请求微信降价订阅消息授权。
 * 必须在用户点击手势直接触发的调用链内同步发起，且无论结果如何均不阻塞提醒保存。
 */
function requestPriceAlertSubscribe(templateId: string): Promise<SubscribeStatus> {
  const trimmedId = templateId.trim();
  if (!trimmedId || typeof wx.requestSubscribeMessage !== 'function') {
    return Promise.resolve('skipped');
  }

  return new Promise<SubscribeStatus>((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds: [trimmedId],
      success(res) {
        resolve(res[trimmedId] === 'accept' ? 'accepted' : 'rejected');
      },
      fail(err) {
        // 20004 表示用户关闭了小程序订阅消息主开关
        resolve(err.errCode === 20004 ? 'rejected' : 'skipped');
      },
    });
  });
}

const CHART_FONT = '10px sans-serif';
const MAX_CHART_RETRY = 2;
const DEFAULT_CHART_EMPTY_TEXT = '暂无走势数据';
const OFFER_JUMP_CACHE_TTL_MS = 900_000;
const CLIPBOARD_FAIL_TOAST = '复制失败，请手动复制或检查剪贴板权限';
const PDD_UNAVAILABLE_TOAST = '该商品暂不可跳转或已下架，请稍后再试';

/** 提取合法的 http(s):// 外部链接，过滤小程序内部相对路径（如 pages/...） */
function extractHttpUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^https?:\/\/[^\s/]+(?:\/\S*)?$/i.test(trimmed) ? trimmed : '';
}

function getDevicePixelRatio(): number {
  try {
    if (typeof wx.getWindowInfo === 'function') {
      return wx.getWindowInfo().pixelRatio || 2;
    }
    return wx.getSystemInfoSync().pixelRatio || 2;
  } catch {
    return 2;
  }
}

interface PlatformFilterTab {
  platform: string;
  label: string;
  count: number;
}

interface PlatformVisualMeta {
  visualKey: 'taobao' | 'tmall' | 'pdd' | 'xianyu' | 'surugaya' | 'default';
  badgeText: string;
  displayLabel: string;
}

function resolvePlatformVisual(offer: PlatformOfferDto): PlatformVisualMeta {
  if (offer.platform === 'TAOBAO') {
    const shop = offer.shopName ?? '';
    const title = offer.title ?? '';
    if (shop.includes('天猫') || title.includes('天猫')) {
      return { visualKey: 'tmall', badgeText: '猫', displayLabel: '天猫' };
    }
    return { visualKey: 'taobao', badgeText: '淘', displayLabel: '淘宝' };
  }
  if (offer.platform === 'PINDUODUO') {
    return { visualKey: 'pdd', badgeText: '拼', displayLabel: '拼多多' };
  }
  if (offer.platform === 'XIANYU') {
    return { visualKey: 'xianyu', badgeText: '闲', displayLabel: '闲鱼' };
  }
  if (offer.platform === 'SURUGAYA') {
    return { visualKey: 'surugaya', badgeText: '骏', displayLabel: '骏河屋' };
  }
  const fallbackLabel: string = PLATFORM_LABELS[offer.platform] ?? String(offer.platform);
  return {
    visualKey: 'default',
    badgeText: fallbackLabel.slice(0, 1) || '商',
    displayLabel: fallbackLabel,
  };
}

const PROMO_TAG_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/百亿补贴/, '百亿补贴'],
  [/官方旗舰店/, '官方旗舰店'],
  [/旗舰店/, '旗舰店'],
  [/券后|立减|满减|领券/, '领券优惠'],
  [/顺丰包邮/, '顺丰包邮'],
  [/包邮/, '包邮'],
];

function extractOfferPromoTags(offer: PlatformOfferDto): string[] {
  const combined = `${offer.shopName ?? ''} ${offer.title ?? ''}`;
  const tags: string[] = [];
  for (const [pattern, label] of PROMO_TAG_PATTERNS) {
    if (pattern.test(combined)) {
      if (label === '旗舰店' && tags.includes('官方旗舰店')) continue;
      if (label === '包邮' && tags.includes('顺丰包邮')) continue;
      tags.push(label);
      if (tags.length >= 2) break;
    }
  }
  return tags;
}

interface OfferView extends PlatformOfferDto {
  platformLabel: string;
  platformDisplayLabel: string;
  platformBadgeText: string;
  platformVisualKey: PlatformVisualMeta['visualKey'];
  promoTags: string[];
  conditionLabel: string;
  cnyPriceText: string;
  originalPriceNote: string;
  actionLabel: string;
}

function buildPlatformTabs(offerViews: OfferView[]): PlatformFilterTab[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const offer of offerViews) {
    const platform = offer.platform;
    if (!platform) continue;
    const existing = counts.get(platform);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(platform, {
        label: offer.platformLabel.trim() || platform,
        count: 1,
      });
    }
  }

  const tabs: PlatformFilterTab[] = [{ platform: 'ALL', label: '全部', count: offerViews.length }];
  counts.forEach((item, platform) => {
    tabs.push({ platform, label: item.label, count: item.count });
  });
  return tabs;
}

interface DetailView extends ProductDetailDto {
  categoryLabel: string;
  releaseDateText: string;
  lowestPriceText: string;
  hasOfficialPrice: boolean;
  officialPriceText: string;
  officialJpyAmountText: string;
  officialJpyNote: string;
  premiumText: string;
  isDiscount: boolean;
  offerViews: OfferView[];
}

Page({
  alertSubmitLock: false,
  favoriteSubmitting: false,
  chartRenderToken: 0,
  chartRetryTimer: null as ReturnType<typeof setTimeout> | null,
  isUnloaded: false,
  offerJumpCache: null as Map<string, { data: OfferJumpDto; expiresAt: number }> | null,
  jumpInFlightOfferId: '',

  data: {
    productId: '',
    loading: true,
    errorMessage: '',
    detail: null as DetailView | null,
    activePlatform: 'ALL',
    platformTabs: [] as PlatformFilterTab[],
    filteredOfferViews: [] as OfferView[],
    chartImageUrl: '',
    chartEmptyText: DEFAULT_CHART_EMPTY_TEXT,
    disclaimerPopupVisible: false,
    alertDialogVisible: false,
    alertTargetPrice: '',
    alertSubmitting: false,
    alertConfirmBtn: { content: '确定', disabled: false, loading: false },
    alertCancelBtn: { content: '取消', disabled: false },
  },

  onLoad(query: Record<string, string | undefined>) {
    this.favoriteSubmitting = false;
    this.offerJumpCache = new Map<string, { data: OfferJumpDto; expiresAt: number }>();
    this.jumpInFlightOfferId = '';
    const id = query['id'];
    if (!id) {
      this.setData({ loading: false, errorMessage: '缺少商品 ID' });
      return;
    }
    this.setData({ productId: id });
    void this.loadDetail(id);
  },

  onUnload() {
    this.isUnloaded = true;
    this.favoriteSubmitting = false;
    this.chartRenderToken += 1;
    this.clearChartRetryTimer();
    this.offerJumpCache?.clear();
    this.offerJumpCache = null;
    this.jumpInFlightOfferId = '';
  },

  getOfferJumpCache(): Map<string, { data: OfferJumpDto; expiresAt: number }> {
    if (!this.offerJumpCache) {
      this.offerJumpCache = new Map<string, { data: OfferJumpDto; expiresAt: number }>();
    }
    return this.offerJumpCache;
  },

  clearChartRetryTimer() {
    if (this.chartRetryTimer !== null) {
      clearTimeout(this.chartRetryTimer);
      this.chartRetryTimer = null;
    }
  },

  async loadDetail(id: string) {
    this.clearChartRetryTimer();
    this.offerJumpCache?.clear();
    this.jumpInFlightOfferId = '';
    const renderToken = ++this.chartRenderToken;
    this.setData({
      loading: true,
      errorMessage: '',
      chartImageUrl: '',
      chartEmptyText: DEFAULT_CHART_EMPTY_TEXT,
    });
    try {
      const data = await request<ProductDetailDto>({ url: `/products/${id}` });
      if (this.isUnloaded || renderToken !== this.chartRenderToken) return;

      const offerViews: OfferView[] = data.offers.map((offer) => {
        const visual = resolvePlatformVisual(offer);
        return {
          ...offer,
          platformLabel: PLATFORM_LABELS[offer.platform] ?? offer.platform,
          platformDisplayLabel: visual.displayLabel,
          platformBadgeText: visual.badgeText,
          platformVisualKey: visual.visualKey,
          promoTags: extractOfferPromoTags(offer),
          conditionLabel: CONDITION_LABELS[offer.condition],
          cnyPriceText: formatYuan(offer.cnyPriceCents),
          originalPriceNote: offer.currency === 'JPY' ? `约 ${offer.originalPriceAmount} 日元` : '',
          actionLabel: '去看看',
        };
      });

      const platformTabs = buildPlatformTabs(offerViews);

      const detail: DetailView = {
        ...data,
        categoryLabel: CATEGORY_LABELS[data.category],
        releaseDateText: formatReleaseDate(data.releaseDate),
        lowestPriceText: formatYuan(data.lowestCnyPriceCents),
        hasOfficialPrice:
          typeof data.officialPriceCents === 'number' &&
          Number.isFinite(data.officialPriceCents) &&
          data.officialPriceCents > 0,
        officialPriceText: formatYuan(data.officialPriceCents),
        officialJpyAmountText: formatOfficialJpyAmount(
          data.officialCurrency,
          data.officialOriginalAmount,
        ),
        officialJpyNote: formatOfficialJpyNote(
          data.officialCurrency,
          data.officialOriginalAmount,
          data.lowestCnyPriceCents,
        ),
        premiumText: formatPremiumText(data.premiumRatePercent),
        isDiscount: (data.premiumRatePercent ?? 0) < 0,
        offerViews,
      };

      this.setData(
        {
          detail,
          activePlatform: 'ALL',
          platformTabs,
          filteredOfferViews: offerViews,
          loading: false,
          chartImageUrl: '',
        },
        () => {
          if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
          this.drawPriceChart(data.priceHistory ?? [], renderToken);
        },
      );
    } catch (err) {
      if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
      this.setData({
        loading: false,
        errorMessage: err instanceof Error ? err.message : '加载失败',
      });
    }
  },

  scheduleChartRetry(history: PricePointDto[], renderToken: number, retryCount: number) {
    if (this.isUnloaded || renderToken !== this.chartRenderToken || retryCount >= MAX_CHART_RETRY) {
      return;
    }
    this.clearChartRetryTimer();
    this.chartRetryTimer = setTimeout(() => {
      this.chartRetryTimer = null;
      if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
      this.drawPriceChart(history, renderToken, retryCount + 1);
    }, 60);
  },

  drawPriceChart(history: PricePointDto[], renderToken: number, retryCount = 0) {
    this.clearChartRetryTimer();
    if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
    if (!history || history.length === 0) {
      if (this.data.chartImageUrl || this.data.chartEmptyText !== DEFAULT_CHART_EMPTY_TEXT) {
        this.setData({ chartImageUrl: '', chartEmptyText: DEFAULT_CHART_EMPTY_TEXT });
      }
      return;
    }

    // 按日期聚合每日全平台最低价
    const dailyMap = new Map<string, number>();
    for (const point of history) {
      const prev = dailyMap.get(point.date);
      if (prev === undefined || point.cnyPriceCents < prev) {
        dailyMap.set(point.date, point.cnyPriceCents);
      }
    }
    const entries = Array.from(dailyMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) {
      if (this.data.chartImageUrl || this.data.chartEmptyText !== DEFAULT_CHART_EMPTY_TEXT) {
        this.setData({ chartImageUrl: '', chartEmptyText: DEFAULT_CHART_EMPTY_TEXT });
      }
      return;
    }
    if (entries.length === 1) {
      const priceText = formatYuan(entries[0][1]);
      const singleDayText = `已记录今日最低价 ¥${priceText}，次日同步后生成走势图`;
      if (this.data.chartImageUrl || this.data.chartEmptyText !== singleDayText) {
        this.setData({ chartImageUrl: '', chartEmptyText: singleDayText });
      }
      return;
    }
    if (this.data.chartEmptyText !== DEFAULT_CHART_EMPTY_TEXT) {
      this.setData({ chartEmptyText: DEFAULT_CHART_EMPTY_TEXT });
    }

    const query = wx.createSelectorQuery();
    query
      .select('#priceChart')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (this.isUnloaded || renderToken !== this.chartRenderToken) return;

        const info = res[0] as {
          node: WechatMiniprogram.Canvas;
          width: number;
          height: number;
        } | null;
        if (!info?.node || info.width <= 0 || info.height <= 0) {
          this.scheduleChartRetry(history, renderToken, retryCount);
          return;
        }

        const canvas = info.node;
        const ctx = canvas.getContext('2d') as {
          setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
          scale(x: number, y: number): void;
          clearRect(x: number, y: number, w: number, h: number): void;
          fillRect(x: number, y: number, w: number, h: number): void;
          beginPath(): void;
          moveTo(x: number, y: number): void;
          lineTo(x: number, y: number): void;
          stroke(): void;
          fillText(text: string, x: number, y: number): void;
          measureText?(text: string): { width: number };
          strokeStyle: string;
          fillStyle: string;
          lineWidth: number;
          font: string;
          textAlign: 'left' | 'right' | 'center' | 'start' | 'end';
        };
        const cssWidth = Math.max(1, Math.round(info.width));
        const cssHeight = Math.max(1, Math.round(info.height));
        const dpr = getDevicePixelRatio();
        canvas.width = Math.max(1, Math.round(cssWidth * dpr));
        canvas.height = Math.max(1, Math.round(cssHeight * dpr));
        const scaleX = canvas.width / cssWidth;
        const scaleY = canvas.height / cssHeight;
        if (typeof ctx.setTransform === 'function') {
          ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        } else {
          ctx.scale(scaleX, scaleY);
        }
        ctx.clearRect(0, 0, cssWidth, cssHeight);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cssWidth, cssHeight);

        const values = entries.map(([, v]) => v);
        const minV = values.reduce((acc, v) => (v < acc ? v : acc), values[0]);
        const maxV = values.reduce((acc, v) => (v > acc ? v : acc), values[0]);
        const isFlat = maxV === minV;
        const span = Math.max(100, maxV - minV);

        const maxLabel = `¥${formatYuan(maxV)}`;
        const minLabel = `¥${formatYuan(minV)}`;
        const labelGap = 6;
        const minLeftMargin = 6;

        ctx.font = CHART_FONT;
        const measuredMaxWidth =
          typeof ctx.measureText === 'function'
            ? Math.max(ctx.measureText(maxLabel).width, ctx.measureText(minLabel).width)
            : 0;
        const maxPadLeft = Math.max(56, Math.floor(cssWidth * 0.35));
        const padLeft = Math.min(
          maxPadLeft,
          Math.max(56, Math.ceil(measuredMaxWidth) + labelGap + minLeftMargin),
        );
        const padRight = 16;
        const padTop = 18;
        const padBottom = 26;
        const w = Math.max(1, cssWidth - padLeft - padRight);
        const h = Math.max(1, cssHeight - padTop - padBottom);

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, padTop);
        ctx.lineTo(padLeft, padTop + h);
        ctx.lineTo(padLeft + w, padTop + h);
        ctx.stroke();

        // Y 轴高低价刻度（右对齐贴在轴线左侧，避免左侧文字被裁剪）
        ctx.fillStyle = '#64748b';
        ctx.font = CHART_FONT;
        ctx.textAlign = 'right';
        ctx.fillText(maxLabel, padLeft - labelGap, padTop + 4);
        ctx.fillText(minLabel, padLeft - labelGap, padTop + h);
        ctx.textAlign = 'left';

        // 折线路径
        ctx.strokeStyle = '#0052d9';
        ctx.lineWidth = 2;
        ctx.beginPath();
        entries.forEach(([, val], index) => {
          const x = padLeft + (w * index) / (entries.length - 1);
          const y = isFlat ? padTop + h / 2 : padTop + h - ((val - minV) / span) * h;
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        // 首尾日期标签（尾日期右对齐折线右端，避免被右侧截断）
        const dateLabelY = padTop + h + 16;
        ctx.textAlign = 'left';
        ctx.fillText(entries[0][0].slice(5), padLeft, dateLabelY);
        const lastLabel = entries[entries.length - 1][0].slice(5);
        ctx.textAlign = 'right';
        ctx.fillText(lastLabel, padLeft + w, dateLabelY);
        ctx.textAlign = 'left';

        if (typeof wx.canvasToTempFilePath !== 'function') return;

        // 延迟一拍等待离屏 Canvas 2D 刷新完成后再导出，避免 iOS 偶发空图
        wx.nextTick(() => {
          if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
          wx.canvasToTempFilePath({
            canvas,
            x: 0,
            y: 0,
            width: cssWidth,
            height: cssHeight,
            destWidth: canvas.width,
            destHeight: canvas.height,
            fileType: 'png',
            success: (exportRes) => {
              if (this.isUnloaded || renderToken !== this.chartRenderToken) return;
              if (exportRes.tempFilePath) {
                this.setData({ chartImageUrl: exportRes.tempFilePath });
              } else {
                this.scheduleChartRetry(history, renderToken, retryCount);
              }
            },
            fail: () => {
              this.scheduleChartRetry(history, renderToken, retryCount);
            },
          });
        });
      });
  },

  onOpenDisclaimerPopup() {
    this.setData({ disclaimerPopupVisible: true });
  },

  onCloseDisclaimerPopup() {
    if (!this.data.disclaimerPopupVisible) return;
    this.setData({ disclaimerPopupVisible: false });
  },

  onDisclaimerPopupVisibleChange(e: WechatMiniprogram.CustomEvent<{ visible: boolean }>) {
    this.setData({ disclaimerPopupVisible: Boolean(e.detail?.visible) });
  },

  onSelectPlatformTab(e: WechatMiniprogram.BaseEvent) {
    const detail = this.data.detail;
    if (!detail || this.data.platformTabs.length === 0) return;

    const rawPlatform = (e.currentTarget.dataset as { platform?: unknown }).platform;
    const platform = typeof rawPlatform === 'string' && rawPlatform ? rawPlatform : 'ALL';

    if (platform !== 'ALL' && !this.data.platformTabs.some((tab) => tab.platform === platform)) {
      return;
    }

    const nextPlatform =
      platform !== 'ALL' && platform === this.data.activePlatform ? 'ALL' : platform;

    if (nextPlatform === this.data.activePlatform) return;

    const filteredOfferViews =
      nextPlatform === 'ALL'
        ? detail.offerViews
        : detail.offerViews.filter((item) => item.platform === nextPlatform);

    this.setData({
      activePlatform: nextPlatform,
      filteredOfferViews,
    });
  },

  onTapOfferAction(e: WechatMiniprogram.TouchEvent) {
    const { offerId, platform, jumpType, payload, label } = e.currentTarget.dataset as {
      offerId?: string;
      platform?: string;
      jumpType?: string;
      payload?: string;
      label?: string;
    };
    const safePayload = typeof payload === 'string' ? payload : '';
    const safeLabel = typeof label === 'string' ? label : '';

    if (platform === 'PINDUODUO' && jumpType === 'MINI_PROGRAM' && offerId) {
      if (this.jumpInFlightOfferId) {
        return;
      }

      const jumpCache = this.getOfferJumpCache();
      const cached = jumpCache.get(offerId);
      if (cached) {
        if (
          cached.expiresAt > Date.now() &&
          cached.data.miniProgram?.appId &&
          cached.data.miniProgram?.path
        ) {
          // 缓存命中时在点击事件手势链内同步发起跳转
          this.navigateToPddMiniProgram(cached.data, safePayload);
          return;
        }
        jumpCache.delete(offerId);
      }

      void this.resolveAndJumpPdd(offerId, safePayload);
      return;
    }

    if (platform === 'TAOBAO' && offerId) {
      if (this.jumpInFlightOfferId) {
        return;
      }

      const jumpCache = this.getOfferJumpCache();
      const cached = jumpCache.get(offerId);
      if (cached) {
        const cachedCopyCode =
          typeof cached.data.copyCode === 'string' && cached.data.copyCode.trim()
            ? cached.data.copyCode
            : '';
        if (cached.expiresAt > Date.now() && cached.data.platform === 'TAOBAO' && cachedCopyCode) {
          this.copyTaobaoCode(cachedCopyCode);
          return;
        }
        jumpCache.delete(offerId);
      }

      void this.resolveAndCopyTaobao(offerId, safePayload, safeLabel);
      return;
    }

    this.copyOfferPayloadFallback(safePayload, safeLabel);
  },

  copyOfferPayloadFallback(payload: string, platformLabel: string) {
    wx.setClipboardData({
      data: payload,
      success() {
        wx.showToast({
          title: `已复制${platformLabel}信息`,
          icon: 'none',
        });
      },
      fail() {
        wx.showToast({
          title: CLIPBOARD_FAIL_TOAST,
          icon: 'none',
        });
      },
    });
  },

  copyTaobaoCode(copyCode: string) {
    wx.setClipboardData({
      data: copyCode,
      success() {
        wx.showToast({
          icon: 'none',
          title: '已复制淘口令，打开手机淘宝查看',
        });
      },
      fail() {
        wx.showToast({
          title: CLIPBOARD_FAIL_TOAST,
          icon: 'none',
        });
      },
    });
  },

  async resolveAndCopyTaobao(offerId: string, originalPayload: string, platformLabel: string) {
    const renderToken = this.chartRenderToken;
    this.jumpInFlightOfferId = offerId;
    wx.showLoading({ title: '正在获取口令...' });

    let jumpData: OfferJumpDto | null;
    try {
      jumpData = await request<OfferJumpDto>({
        url: `/products/offers/${encodeURIComponent(offerId)}/jump`,
        method: 'POST',
      });
    } catch {
      jumpData = null;
    } finally {
      if (this.jumpInFlightOfferId === offerId) {
        this.jumpInFlightOfferId = '';
      }
      wx.hideLoading();
    }

    if (this.isUnloaded || renderToken !== this.chartRenderToken) {
      return;
    }

    const copyCode =
      typeof jumpData?.copyCode === 'string' && jumpData.copyCode.trim() ? jumpData.copyCode : '';
    if (jumpData && jumpData.platform === 'TAOBAO' && copyCode) {
      const normalizedJumpData: OfferJumpDto = {
        ...jumpData,
        copyCode,
      };
      this.getOfferJumpCache().set(offerId, {
        data: normalizedJumpData,
        expiresAt: Date.now() + OFFER_JUMP_CACHE_TTL_MS,
      });
      this.copyTaobaoCode(copyCode);
      return;
    }

    const fallbackText = (
      jumpData?.fallbackUrl ||
      jumpData?.jumpPayload ||
      originalPayload ||
      ''
    ).trim();
    if (!fallbackText) {
      wx.showToast({
        title: '暂无可用的淘宝链接',
        icon: 'none',
      });
      return;
    }

    this.copyOfferPayloadFallback(fallbackText, platformLabel);
  },

  async resolveAndJumpPdd(offerId: string, originalPayload: string) {
    const renderToken = this.chartRenderToken;
    this.jumpInFlightOfferId = offerId;
    wx.showLoading({ title: '正在获取链接...' });

    let jumpData: OfferJumpDto | null;
    try {
      jumpData = await request<OfferJumpDto>({
        url: `/products/offers/${encodeURIComponent(offerId)}/jump`,
        method: 'POST',
      });
    } catch {
      jumpData = null;
    } finally {
      if (this.jumpInFlightOfferId === offerId) {
        this.jumpInFlightOfferId = '';
      }
      wx.hideLoading();
    }

    if (this.isUnloaded || renderToken !== this.chartRenderToken) {
      return;
    }

    const appId = jumpData?.miniProgram?.appId?.trim();
    const path = jumpData?.miniProgram?.path?.trim();
    if (jumpData && jumpData.platform === 'PINDUODUO' && appId && path) {
      const normalizedJumpData: OfferJumpDto = {
        ...jumpData,
        miniProgram: { appId, path },
      };
      this.getOfferJumpCache().set(offerId, {
        data: normalizedJumpData,
        expiresAt: Date.now() + OFFER_JUMP_CACHE_TTL_MS,
      });
      this.navigateToPddMiniProgram(normalizedJumpData, originalPayload);
      return;
    }

    this.copyPddFallback(jumpData, originalPayload);
  },

  copyPddFallback(jumpData: OfferJumpDto | null, originalPayload: string) {
    const fallbackUrl =
      extractHttpUrl(jumpData?.fallbackUrl) ||
      extractHttpUrl(jumpData?.jumpPayload) ||
      extractHttpUrl(originalPayload);
    if (!fallbackUrl) {
      wx.showToast({
        title: PDD_UNAVAILABLE_TOAST,
        icon: 'none',
      });
      return;
    }

    wx.setClipboardData({
      data: fallbackUrl,
      success() {
        wx.showToast({
          title: '已复制拼多多链接，可粘贴到微信打开',
          icon: 'none',
        });
      },
      fail() {
        wx.showToast({
          title: CLIPBOARD_FAIL_TOAST,
          icon: 'none',
        });
      },
    });
  },

  navigateToPddMiniProgram(jumpData: OfferJumpDto, originalPayload: string) {
    const appId = jumpData.miniProgram?.appId?.trim();
    const path = jumpData.miniProgram?.path?.trim();
    if (typeof wx.navigateToMiniProgram !== 'function' || !appId || !path) {
      this.copyPddFallback(jumpData, originalPayload);
      return;
    }

    wx.navigateToMiniProgram({
      appId,
      path,
      fail: (err) => {
        if (this.isUnloaded) return;
        const msg = (err?.errMsg ?? '').toLowerCase();
        if (msg.includes('cancel')) {
          return;
        }
        if (msg.includes('gesture') || msg.includes('tap')) {
          const hasFallbackUrl = Boolean(
            extractHttpUrl(jumpData.fallbackUrl) ||
            extractHttpUrl(jumpData.jumpPayload) ||
            extractHttpUrl(originalPayload),
          );
          wx.showModal({
            title: '前往拼多多',
            content: '已生成拼多多直达链接，是否立即打开？',
            confirmText: '立即前往',
            cancelText: hasFallbackUrl ? '复制链接' : '取消',
            success: (modalRes) => {
              if (this.isUnloaded) return;
              if (modalRes.confirm) {
                wx.navigateToMiniProgram({
                  appId,
                  path,
                  fail: (retryErr) => {
                    if (this.isUnloaded) return;
                    const retryMsg = (retryErr?.errMsg ?? '').toLowerCase();
                    if (retryMsg.includes('cancel')) {
                      return;
                    }
                    this.copyPddFallback(jumpData, originalPayload);
                  },
                });
              } else if (hasFallbackUrl) {
                this.copyPddFallback(jumpData, originalPayload);
              }
            },
            fail: () => {
              if (this.isUnloaded) return;
              this.copyPddFallback(jumpData, originalPayload);
            },
          });
          return;
        }
        this.copyPddFallback(jumpData, originalPayload);
      },
    });
  },

  async onToggleFavorite() {
    const detail = this.data.detail;
    if (!detail || this.favoriteSubmitting) return;
    this.favoriteSubmitting = true;
    try {
      if (detail.isFavorited) {
        await request({ url: `/me/favorites/${detail.id}`, method: 'DELETE' });
        if (this.isUnloaded) return;
        this.setData({ 'detail.isFavorited': false });
        wx.showToast({ title: '已取消收藏', icon: 'none' });
      } else {
        await request({ url: `/me/favorites/${detail.id}`, method: 'POST' });
        if (this.isUnloaded) return;
        this.setData({ 'detail.isFavorited': true });
        wx.showToast({ title: '已加入收藏', icon: 'success' });
      }
    } catch (err) {
      if (this.isUnloaded) return;
      wx.showToast({
        title: err instanceof Error ? err.message : '操作失败',
        icon: 'none',
      });
    } finally {
      this.favoriteSubmitting = false;
    }
  },

  promptLoginForAlert() {
    wx.showModal({
      title: '请先登录',
      content: '请先登录后再设置降价提醒，是否前往「我的」页面登录？',
      confirmText: '去登录',
      cancelText: '暂不',
      success(res) {
        if (res.confirm) {
          wx.switchTab({ url: '/pages/profile/index' });
        }
      },
    });
  },

  onSetAlert() {
    if (!this.data.detail || this.alertSubmitLock || this.data.alertSubmitting) return;
    if (!getAccessToken()) {
      this.promptLoginForAlert();
      return;
    }
    this.setData({
      alertDialogVisible: true,
      alertTargetPrice: '',
    });
  },

  onAlertPriceChange(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ alertTargetPrice: e.detail?.value ?? '' });
  },

  onAlertPriceClear() {
    this.setData({ alertTargetPrice: '' });
  },

  onCloseAlertDialog() {
    if (!this.data.alertDialogVisible || this.alertSubmitLock || this.data.alertSubmitting) return;
    this.setData({
      alertDialogVisible: false,
      alertTargetPrice: '',
    });
  },

  onConfirmAlertDialog() {
    const detail = this.data.detail;
    if (!detail || this.alertSubmitLock || this.data.alertSubmitting) return;
    if (!getAccessToken()) {
      this.setData({
        alertDialogVisible: false,
        alertTargetPrice: '',
      });
      this.promptLoginForAlert();
      return;
    }

    const trimmed = this.data.alertTargetPrice.trim();
    const yuan = Number(trimmed);
    const targetCnyPriceCents = Math.round(yuan * 100);
    if (
      !trimmed ||
      !Number.isFinite(yuan) ||
      yuan <= 0 ||
      targetCnyPriceCents <= 0 ||
      targetCnyPriceCents > 2147483647
    ) {
      wx.showToast({ title: '请输入有效的正数金额', icon: 'none' });
      return;
    }

    this.alertSubmitLock = true;
    this.setData({
      alertSubmitting: true,
      alertConfirmBtn: { content: '保存中...', disabled: true, loading: true },
      alertCancelBtn: { content: '取消', disabled: true },
    });

    // 在确认按钮的原生 tap 手势调用链内直接同步触发微信订阅消息授权，规避 iOS 真机回调丢失手势上下文
    void requestPriceAlertSubscribe(PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID)
      .then((subscribeStatus) =>
        request({
          url: '/me/price-alerts',
          method: 'POST',
          data: { productId: detail.id, targetCnyPriceCents },
        }).then(() => subscribeStatus),
      )
      .then((subscribeStatus) => {
        this.setData({
          alertDialogVisible: false,
          alertTargetPrice: '',
        });
        if (subscribeStatus === 'rejected') {
          wx.showToast({ title: '已保存提醒，未开启微信通知', icon: 'none' });
        } else {
          wx.showToast({ title: '提醒已设置', icon: 'success' });
        }
      })
      .catch((err: unknown) => {
        wx.showToast({
          title: err instanceof Error ? err.message : '设置失败',
          icon: 'none',
        });
      })
      .finally(() => {
        this.alertSubmitLock = false;
        this.setData({
          alertSubmitting: false,
          alertConfirmBtn: { content: '确定', disabled: false, loading: false },
          alertCancelBtn: { content: '取消', disabled: false },
        });
      });
  },
});

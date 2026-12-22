import { PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID } from '../../config';
import { request } from '../../utils/request';
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  PLATFORM_LABELS,
  formatPremiumText,
  formatYuan,
} from '../../utils/format';
import type { PlatformOfferDto, PricePointDto, ProductDetailDto } from '../../utils/types';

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

interface OfferView extends PlatformOfferDto {
  platformLabel: string;
  conditionLabel: string;
  cnyPriceText: string;
  originalPriceNote: string;
  actionLabel: string;
}

interface DetailView extends ProductDetailDto {
  categoryLabel: string;
  lowestPriceText: string;
  officialPriceText: string;
  premiumText: string;
  isDiscount: boolean;
  offerViews: OfferView[];
}

Page({
  alertSubmitLock: false,

  data: {
    productId: '',
    loading: true,
    errorMessage: '',
    detail: null as DetailView | null,
    alertDialogVisible: false,
    alertTargetPrice: '',
    alertSubmitting: false,
    alertConfirmBtn: { content: '确定', disabled: false, loading: false },
    alertCancelBtn: { content: '取消', disabled: false },
  },

  onLoad(query: Record<string, string | undefined>) {
    const id = query['id'];
    if (!id) {
      this.setData({ loading: false, errorMessage: '缺少商品 ID' });
      return;
    }
    this.setData({ productId: id });
    void this.loadDetail(id);
  },

  async loadDetail(id: string) {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const data = await request<ProductDetailDto>({ url: `/products/${id}` });
      const offerViews: OfferView[] = data.offers.map((offer) => ({
        ...offer,
        platformLabel: PLATFORM_LABELS[offer.platform],
        conditionLabel: CONDITION_LABELS[offer.condition],
        cnyPriceText: formatYuan(offer.cnyPriceCents),
        originalPriceNote: offer.currency === 'JPY' ? `约 ${offer.originalPriceAmount} 日元` : '',
        actionLabel: offer.jumpType === 'COPY_CODE' ? '复制口令' : '查看链接',
      }));

      const detail: DetailView = {
        ...data,
        categoryLabel: CATEGORY_LABELS[data.category],
        lowestPriceText: formatYuan(data.lowestCnyPriceCents),
        officialPriceText: formatYuan(data.officialPriceCents),
        premiumText: formatPremiumText(data.premiumRatePercent),
        isDiscount: (data.premiumRatePercent ?? 0) < 0,
        offerViews,
      };

      this.setData({ detail }, () => {
        this.drawPriceChart(data.priceHistory);
      });
    } catch (err) {
      this.setData({ errorMessage: err instanceof Error ? err.message : '加载失败' });
    } finally {
      this.setData({ loading: false });
    }
  },

  redrawPriceChart() {
    if (this.data.alertDialogVisible || !this.data.detail) return;
    this.drawPriceChart(this.data.detail.priceHistory);
  },

  drawPriceChart(history: PricePointDto[], retryCount = 0) {
    if (this.data.alertDialogVisible || !history || history.length === 0) return;

    // 按日期聚合每日全平台最低价
    const dailyMap = new Map<string, number>();
    for (const point of history) {
      const prev = dailyMap.get(point.date);
      if (prev === undefined || point.cnyPriceCents < prev) {
        dailyMap.set(point.date, point.cnyPriceCents);
      }
    }
    const entries = Array.from(dailyMap.entries()).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length < 2) return;

    const query = wx.createSelectorQuery();
    query
      .select('#priceChart')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (this.data.alertDialogVisible) return;

        const info = res[0] as {
          node: WechatMiniprogram.Canvas;
          width: number;
          height: number;
        } | null;
        if (!info?.node || info.width <= 0 || info.height <= 0) {
          if (retryCount < 2) {
            wx.nextTick(() => {
              if (!this.data.alertDialogVisible) {
                this.drawPriceChart(history, retryCount + 1);
              }
            });
          }
          return;
        }

        const canvas = info.node;
        const ctx = canvas.getContext('2d') as {
          setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
          scale(x: number, y: number): void;
          clearRect(x: number, y: number, w: number, h: number): void;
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
        const dpr = wx.getWindowInfo().pixelRatio || 2;
        canvas.width = info.width * dpr;
        canvas.height = info.height * dpr;
        ctx.setTransform?.(1, 0, 0, 1, 0, 0);
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, info.width, info.height);

        const values = entries.map(([, v]) => v);
        const minV = Math.min(...values);
        const maxV = Math.max(...values);
        const span = Math.max(100, maxV - minV);

        const maxLabel = `¥${formatYuan(maxV)}`;
        const minLabel = `¥${formatYuan(minV)}`;
        const labelGap = 6;
        const minLeftMargin = 6;

        ctx.font = '10px sans-serif';
        const measuredMaxWidth =
          typeof ctx.measureText === 'function'
            ? Math.max(ctx.measureText(maxLabel).width, ctx.measureText(minLabel).width)
            : 0;
        const maxPadLeft = Math.max(56, Math.floor(info.width * 0.35));
        const padLeft = Math.min(
          maxPadLeft,
          Math.max(56, Math.ceil(measuredMaxWidth) + labelGap + minLeftMargin),
        );
        const padRight = 16;
        const padTop = 18;
        const padBottom = 26;
        const w = Math.max(1, info.width - padLeft - padRight);
        const h = Math.max(1, info.height - padTop - padBottom);

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, padTop);
        ctx.lineTo(padLeft, padTop + h);
        ctx.lineTo(padLeft + w, padTop + h);
        ctx.stroke();

        // Y 轴高低价刻度（右对齐贴在轴线左侧，避免左侧文字被裁剪）
        ctx.fillStyle = '#64748b';
        ctx.font = '10px sans-serif';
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
          const y = padTop + h - ((val - minV) / span) * h;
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
      });
  },

  onTapOfferAction(e: WechatMiniprogram.TouchEvent) {
    const { payload, label } = e.currentTarget.dataset as { payload: string; label: string };
    wx.setClipboardData({
      data: payload,
      success() {
        wx.showToast({
          title: `已复制${label}信息`,
          icon: 'success',
        });
      },
    });
  },

  async onToggleFavorite() {
    const detail = this.data.detail;
    if (!detail) return;
    try {
      if (detail.isFavorited) {
        await request({ url: `/me/favorites/${detail.id}`, method: 'DELETE' });
        this.setData({ 'detail.isFavorited': false });
        wx.showToast({ title: '已取消收藏', icon: 'none' });
      } else {
        await request({ url: `/me/favorites/${detail.id}`, method: 'POST' });
        this.setData({ 'detail.isFavorited': true });
        wx.showToast({ title: '已加入收藏', icon: 'success' });
      }
    } catch (err) {
      wx.showToast({
        title: err instanceof Error ? err.message : '操作失败',
        icon: 'none',
      });
    }
  },

  onSetAlert() {
    if (!this.data.detail || this.alertSubmitLock || this.data.alertSubmitting) return;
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
    this.setData(
      {
        alertDialogVisible: false,
        alertTargetPrice: '',
      },
      () => {
        this.redrawPriceChart();
      },
    );
  },

  onConfirmAlertDialog() {
    const detail = this.data.detail;
    if (!detail || this.alertSubmitLock || this.data.alertSubmitting) return;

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
        this.setData(
          {
            alertDialogVisible: false,
            alertTargetPrice: '',
          },
          () => {
            this.redrawPriceChart();
          },
        );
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

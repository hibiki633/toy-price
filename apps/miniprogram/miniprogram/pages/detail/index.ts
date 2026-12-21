import { request } from '../../utils/request';
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  PLATFORM_LABELS,
  formatPremiumText,
  formatYuan,
} from '../../utils/format';
import type { PlatformOfferDto, PricePointDto, ProductDetailDto } from '../../utils/types';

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
  data: {
    productId: '',
    loading: true,
    errorMessage: '',
    detail: null as DetailView | null,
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

  drawPriceChart(history: PricePointDto[]) {
    if (!history || history.length === 0) return;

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
        const info = res[0] as {
          node: WechatMiniprogram.Canvas;
          width: number;
          height: number;
        } | null;
        if (!info?.node) return;

        const canvas = info.node;
        const ctx = canvas.getContext('2d') as {
          scale(x: number, y: number): void;
          clearRect(x: number, y: number, w: number, h: number): void;
          beginPath(): void;
          moveTo(x: number, y: number): void;
          lineTo(x: number, y: number): void;
          stroke(): void;
          fillText(text: string, x: number, y: number): void;
          strokeStyle: string;
          fillStyle: string;
          lineWidth: number;
          font: string;
        };
        const dpr = wx.getWindowInfo().pixelRatio || 2;
        canvas.width = info.width * dpr;
        canvas.height = info.height * dpr;
        ctx.scale(dpr, dpr);

        const padLeft = 56;
        const padRight = 16;
        const padTop = 18;
        const padBottom = 26;
        const w = info.width - padLeft - padRight;
        const h = info.height - padTop - padBottom;

        const values = entries.map(([, v]) => v);
        const minV = Math.min(...values);
        const maxV = Math.max(...values);
        const span = Math.max(100, maxV - minV);

        ctx.clearRect(0, 0, info.width, info.height);
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, padTop);
        ctx.lineTo(padLeft, padTop + h);
        ctx.lineTo(padLeft + w, padTop + h);
        ctx.stroke();

        // Y 轴高低价刻度
        ctx.fillStyle = '#64748b';
        ctx.font = '10px sans-serif';
        ctx.fillText(`¥${formatYuan(maxV)}`, 4, padTop + 4);
        ctx.fillText(`¥${formatYuan(minV)}`, 4, padTop + h);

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

        // 首尾日期标签
        ctx.fillText(entries[0][0].slice(5), padLeft, info.height - 6);
        const lastLabel = entries[entries.length - 1][0].slice(5);
        ctx.fillText(lastLabel, padLeft + w - 34, info.height - 6);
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
    const detail = this.data.detail;
    if (!detail) return;
    wx.showModal({
      title: '设置降价提醒',
      editable: true,
      placeholderText: `输入目标价格（元），当前 ¥${detail.lowestPriceText}`,
      success: (res) => {
        if (!res.confirm || !res.content) return;
        const yuan = Number(res.content.trim());
        if (!Number.isFinite(yuan) || yuan <= 0) {
          wx.showToast({ title: '请输入有效的正数金额', icon: 'none' });
          return;
        }
        const targetCnyPriceCents = Math.round(yuan * 100);
        void request({
          url: '/me/price-alerts',
          method: 'POST',
          data: { productId: detail.id, targetCnyPriceCents },
        })
          .then(() => {
            wx.showToast({ title: '提醒已设置', icon: 'success' });
          })
          .catch((err: unknown) => {
            wx.showToast({
              title: err instanceof Error ? err.message : '设置失败',
              icon: 'none',
            });
          });
      },
    });
  },
});

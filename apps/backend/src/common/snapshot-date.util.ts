const ASIA_SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * 将日期按 Asia/Shanghai（UTC+8）规范化为当日 YYYY-MM-DD 字符串与对应的 UTC 零点 Date 对象，
 * 确保北京时间 00:00–07:59 归档到当日且与 MySQL @db.Date 一致
 */
export function normalizeSnapshotDate(date: Date = new Date()): {
  dateObj: Date;
  dateStr: string;
} {
  const shanghaiDate = new Date(date.getTime() + ASIA_SHANGHAI_OFFSET_MS);
  const dateStr = shanghaiDate.toISOString().slice(0, 10);
  const dateObj = new Date(`${dateStr}T00:00:00.000Z`);
  return { dateObj, dateStr };
}

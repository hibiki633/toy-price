/**
 * 将日期规范化为 UTC 零点 Date 对象与 YYYY-MM-DD 字符串，确保与 MySQL @db.Date 一致
 */
export function normalizeSnapshotDate(date: Date = new Date()): {
  dateObj: Date;
  dateStr: string;
} {
  const dateStr = date.toISOString().slice(0, 10);
  const dateObj = new Date(`${dateStr}T00:00:00.000Z`);
  return { dateObj, dateStr };
}

const sizeUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const sizeFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export function formatSize(bytes: number) {
  const unit = Math.min(Math.floor(Math.log2(Math.max(1, bytes)) / 10), sizeUnits.length - 1);
  return `${sizeFormat.format(bytes / 1024 ** unit)} ${sizeUnits[unit]}`;
}

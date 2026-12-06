export function Color(Value: number): string {
  return `rgb(${Math.round((Value >> 11) * 255 / 31)} ${Math.round((Value >> 5 & 63) * 255 / 63)} ${Math.round((Value & 31) * 255 / 31)})`;
}

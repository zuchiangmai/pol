/* 短码（协议 3.3）：2 位日期 + 3 位当日流水 + 1 位 Luhn 校验位，共 6 位。纯函数，不放界面文字。 */

export const luhn = (payload: string): number => {
  let sum = 0;
  for (let i = 0; i < payload.length; i++) {
    let d = payload.charCodeAt(payload.length - 1 - i) - 48;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
};

export function codeOf(day: number, serial: number): string {
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new RangeError("day");
  if (!Number.isInteger(serial) || serial < 1 || serial > 999) throw new RangeError("serial");
  const payload = String(day).padStart(2, "0") + String(serial).padStart(3, "0");
  return payload + luhn(payload);
}

export function parseCode(code: string): { day: number; serial: number } | null {
  if (!/^\d{6}$/.test(code)) return null;
  if (luhn(code.slice(0, 5)) !== Number(code[5])) return null;
  const day = Number(code.slice(0, 2));
  const serial = Number(code.slice(2, 5));
  if (day < 1 || day > 31 || serial < 1) return null;
  return { day, serial };
}

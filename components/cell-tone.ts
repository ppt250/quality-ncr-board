/**
 * 单元格配色。
 *
 * 钉钉多维表格的单选值是有颜色的——「合格」绿、「不合格」红、「让步接收」橙。
 * 我们的字段定义里没有颜色（接口不返回），所以按语义给固定色，其余按名称哈希取色，
 * 同一个人/同一个选项在任何表里颜色都稳定。
 */

export interface Tone {
  bg: string;
  fg: string;
}

const TONES: Tone[] = [
  { bg: "#e8f2ff", fg: "#1a5fd0" },
  { bg: "#e4f6ec", fg: "#17794c" },
  { bg: "#fff2e0", fg: "#a9590b" },
  { bg: "#ffecea", fg: "#bd3a2d" },
  { bg: "#f0ecff", fg: "#5b3fc4" },
  { bg: "#e2f5f6", fg: "#0b6b64" },
  { bg: "#fdeef5", fg: "#ad2a68" },
  { bg: "#eef0f3", fg: "#555c67" },
];

/** 先看语义再看哈希：业务上「不合格」必须一眼是红的，不能碰运气。 */
const RULES: Array<[RegExp, number]> = [
  [/不合格|不良|报废|退货|异常|驳回|逾期|超期|^ng$|fail/i, 3],
  [/让步|返修|挑选|特采|待处理|等待|待定/i, 2],
  [/合格|通过|已闭环|已完成|完成|正常|^ok$|pass/i, 1],
  [/进行中|处理中|待|中$/i, 5],
  [/技术|工程|工艺/i, 4],
  [/供应商|外协|采购/i, 6],
];

function hash(text: string): number {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) {
    value = (value * 31 + text.charCodeAt(index)) % 100000;
  }
  return value;
}

export function optionTone(name: string): Tone {
  for (const [pattern, index] of RULES) {
    if (pattern.test(name)) return TONES[index]!;
  }
  return TONES[hash(name) % TONES.length]!;
}

/** 头像底色：比选项色更深一档，白字才读得清。 */
const AVATAR_TONES = ["#4b7bec", "#2fa55f", "#e8971f", "#7c5cf0", "#17a2a8", "#c2567f", "#5a6b7b"];

export function avatarTone(name: string): string {
  if (!name) return "#9aa0aa";
  return AVATAR_TONES[hash(name) % AVATAR_TONES.length]!;
}

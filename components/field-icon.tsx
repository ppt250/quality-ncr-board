import type { CellKind, SheetField } from "./table-types";

/**
 * 字段类型图标。
 *
 * 多维表格的「像」很大程度上来自表头那个小图标——它一眼说明这列能填什么，
 * 没有它就只有一堆文字，看起来就是普通表格。
 */
export function FieldIcon({ kind }: { kind: CellKind }) {
  const common = {
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "number":
      return (
        <svg {...common}>
          <path d="M6.4 2.8 4.8 13.2M11.2 2.8 9.6 13.2M3 6.2h10.2M2.6 9.8h10.2" />
        </svg>
      );
    case "date":
      return (
        <svg {...common}>
          <rect x="2.4" y="3.4" width="11.2" height="10.2" rx="1.8" />
          <path d="M2.4 6.8h11.2M5.6 2.2v2.4M10.4 2.2v2.4" />
        </svg>
      );
    case "select":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="4.6" />
          <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "multiSelect":
      return (
        <svg {...common}>
          <rect x="2.4" y="2.6" width="6" height="6" rx="1.6" />
          <rect x="7.6" y="7.4" width="6" height="6" rx="1.6" />
        </svg>
      );
    case "user":
      return (
        <svg {...common}>
          <circle cx="8" cy="5.9" r="2.7" />
          <path d="M3.3 13.4c.7-2.5 2.4-3.8 4.7-3.8s4 1.3 4.7 3.8" />
        </svg>
      );
    case "attachment":
      return (
        <svg {...common}>
          <path d="M9.8 5.3 5.9 9.2a2.1 2.1 0 0 0 3 3l3.9-3.9a3.4 3.4 0 0 0-4.8-4.8L3.8 7.3a4.6 4.6 0 0 0 6.5 6.5l2.4-2.4" />
        </svg>
      );
    case "link":
      return (
        <svg {...common}>
          <path d="M6.6 9.4 9.4 6.6" />
          <path d="M7.2 4.6 8.6 3.2a3 3 0 0 1 4.2 4.2l-1.4 1.4M8.8 11.4l-1.4 1.4a3 3 0 0 1-4.2-4.2l1.4-1.4" />
        </svg>
      );
    case "empty":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.4" strokeDasharray="2.4 2.4" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M3.6 4.8h8.8M3.6 8h8.8M3.6 11.2h5.4" />
        </svg>
      );
  }
}

/** 数据表图标：和字段图标区分开，用在左侧清单里。 */
export function SheetIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.8" />
      <path d="M2 6.4h12M6.4 6.4V13M2 9.7h12" />
    </svg>
  );
}

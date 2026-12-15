export type Field = {
  key: string;
  label: string;
  type: string;
  required: boolean;
  description?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  enum?: (string | number | boolean)[];
};
const labels: Record<string, string> = {
  target: "목표 수량",
  actual: "생산 수량",
  line_id: "공정 번호",
  query: "질문",
  question: "질문",
  start_date: "시작 날짜",
  end_date: "종료 날짜",
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function simpleFields(schema: unknown): Field[] | null {
  if (!object(schema) || schema.type !== "object" || !object(schema.properties))
    return null;
  if (
    Object.keys(schema).some(
      (k) =>
        ![
          "type",
          "properties",
          "required",
          "additionalProperties",
          "title",
          "description",
          "$schema",
        ].includes(k),
    )
  )
    return null;
  if (
    schema.additionalProperties !== undefined &&
    schema.additionalProperties !== false
  )
    return null;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      schema.required.some(
        (k) =>
          typeof k !== "string" ||
          !Object.hasOwn(schema.properties as object, k),
      ))
  )
    return null;
  const fields: Field[] = [];
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (
      !object(prop) ||
      !["string", "number", "integer", "boolean"].includes(String(prop.type))
    )
      return null;
    if (
      Object.keys(prop).some(
        (k) =>
          ![
            "type",
            "title",
            "description",
            "minimum",
            "maximum",
            "minLength",
            "maxLength",
            "enum",
            "default",
          ].includes(k),
      )
    )
      return null;
    if (
      prop.enum !== undefined &&
      (!Array.isArray(prop.enum) ||
        prop.enum.length === 0 ||
        prop.enum.some(
          (v) => !["string", "number", "boolean"].includes(typeof v),
        ))
    )
      return null;
    for (const bound of ["minimum", "maximum", "minLength", "maxLength"])
      if (
        prop[bound] !== undefined &&
        (typeof prop[bound] !== "number" || !Number.isFinite(prop[bound]))
      )
        return null;
    fields.push({
      ...prop,
      key,
      label:
        labels[key] ||
        (typeof prop.title === "string" ? prop.title : `입력 항목 · ${key}`),
      type: String(prop.type),
      required: Array.isArray(schema.required) && schema.required.includes(key),
    } as Field);
  }
  return fields.length <= 24 ? fields : null;
}
export function fieldArguments(
  fields: Field[],
  values: Record<string, string>,
): Record<string, unknown> {
  const result = Object.create(null) as Record<string, unknown>;
  for (const f of fields) {
    // Vue number inputs normalize nonempty values to numbers even without .number.
    const raw = String(values[f.key] ?? "");
    if (raw === "") {
      if (f.required) throw new Error(`${f.label}: 값을 입력하세요.`);
      continue;
    }
    let value: string | number | boolean = raw;
    if (f.type === "boolean") {
      if (!["true", "false"].includes(raw))
        throw new Error(`${f.label}: 예 또는 아니오를 선택하세요.`);
      value = raw === "true";
    }
    if (f.type === "integer" || f.type === "number") {
      value = Number(raw);
      if (
        !raw.trim() ||
        !Number.isFinite(value) ||
        (f.type === "integer" && !Number.isSafeInteger(value)) ||
        (f.minimum !== undefined && value < f.minimum) ||
        (f.maximum !== undefined && value > f.maximum)
      )
        throw new Error(
          `${f.label}: 허용 범위의 ${f.type === "integer" ? "정수" : "숫자"}를 입력하세요.`,
        );
    }
    if (
      typeof value === "string" &&
      ((f.minLength !== undefined && [...value].length < f.minLength) ||
        (f.maxLength !== undefined && [...value].length > f.maxLength))
    )
      throw new Error(`${f.label}: 글자 수를 확인하세요.`);
    if (f.enum && !f.enum.includes(value))
      throw new Error(`${f.label}: 목록에서 값을 선택하세요.`);
    result[f.key] = value;
  }
  return result;
}
export const toolTitle = (tool: { name: string; title?: string }) =>
  tool.name === "production_rate"
    ? "생산 달성률 계산"
    : tool.title || tool.name;
/** The native layer marks outcomes with a machine prefix; people only see the sentence. */
export const outcomeUnknown = (raw: string) =>
  raw.includes("MCP_OUTCOME_UNKNOWN");
export const errorText = (raw: string) =>
  raw.replace(/^(?:Error: )?MCP_[A-Z_]+: /, "");
export const cancellationText = (accepted: boolean) =>
  accepted
    ? "대기 취소를 요청했습니다. 대기 중인 Windows 승인 창은 자동으로 닫힙니다. 취소가 접수된 뒤 예를 선택해도 실행되지 않습니다. 이미 전송된 호출이 서버에서 중단되었는지는 확인되지 않습니다."
    : "현재 취소할 요청이 없습니다. 이미 끝났거나 곧 결과가 표시됩니다.";
export const policyMessage = (status?: string) =>
  ({
    valid: "서명된 정책이 적용되었습니다.",
    validEmpty: "정책은 유효하며 승인된 외부 서버가 없습니다.",
    missing: "정책 파일이 없습니다. 관리자에게 정책 배포를 요청하세요.",
    unreadable: "정책 파일을 읽지 못했습니다. 파일 권한을 확인하세요.",
    expired: "정책이 만료되었습니다. 관리자에게 갱신을 요청하세요.",
    invalidSignature: "정책 서명이 일치하지 않습니다. 관리자에게 확인하세요.",
    invalidKey: "정책 검증 키가 잘못되었습니다.",
    missingKey: "정책 검증 키가 없습니다.",
    invalidFormat: "정책 파일 형식이 잘못되었습니다.",
    invalidEntries: "정책의 서버 또는 도구 설정이 잘못되었습니다.",
    tooLarge: "정책 파일이 256 KiB를 초과합니다.",
    wrongTrack: "다른 배포 환경의 정책입니다.",
  })[status || ""] || "";

// Keep the Cloud form within the same limits as the native approval dialog.
// The native side still validates the complete server before every invocation.
type ServerDraft = {
  name: string;
  type: "http" | "stdio";
  path: string;
  args: string;
};
type DraftResult =
  | { entry: import("./api").Entry }
  | { field: "name" | "path" | "args"; error: string };
export function checkServer(
  draft: ServerDraft,
  names: readonly string[],
): DraftResult {
  const name = draft.name.trim(),
    path = draft.path.trim();
  const size = (value: string) => new TextEncoder().encode(value).length;
  const unclear = (value: string) =>
    /[\p{Cc}\p{Cs}\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u.test(
      value,
    );
  if (!name || name.length > 48 || unclear(name) || names.includes(name))
    return {
      field: "name",
      error: "중복되지 않는 서버 이름을 48자 이내로 입력하세요.",
    };
  if (draft.type === "http") {
    let url: URL | undefined;
    try {
      url = new URL(path);
    } catch {
      /* Show the same hint for any invalid URL. */
    }
    if (
      !url ||
      !/^https:\/\/[^/]/.test(path) ||
      !url.hostname ||
      size(url.href) > 2048 ||
      url.username ||
      url.password ||
      /[?#@\\\s]/.test(path) ||
      unclear(path)
    )
      return {
        field: "path",
        error: "사용자 정보, 쿼리, #이 없는 HTTPS 주소를 입력하세요.",
      };
    return { entry: { name, server: { type: "http", url: url.href } } };
  }
  if (!/^[a-z]:[\\/].+\.exe$/i.test(path) || size(path) > 2048 || unclear(path))
    return {
      field: "path",
      error: "드라이브 문자로 시작하는 .exe 파일의 전체 경로를 입력하세요.",
    };
  let args: unknown;
  try {
    args = JSON.parse(draft.args);
  } catch {
    /* Validate parsed data below. */
  }
  if (
    !Array.isArray(args) ||
    args.length > 48 ||
    args.some((v) => typeof v !== "string" || size(v) > 1024 || unclear(v))
  )
    return {
      field: "args",
      error:
        "각 인수를 1,024바이트 이내의 문자열로 입력하세요. JSON 배열에 최대 48개까지 넣을 수 있습니다.",
    };
  if (path.length + JSON.stringify(args).length > 2000)
    return {
      field: "args",
      error:
        "승인 창에 모두 표시할 수 있도록 경로와 인수를 합쳐 2,000자 이내로 줄여 주세요.",
    };
  return {
    entry: { name, server: { type: "stdio", command: path, args, sha256: "" } },
  };
}

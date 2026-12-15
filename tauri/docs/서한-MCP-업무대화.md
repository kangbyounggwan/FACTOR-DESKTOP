# FACTOR Desktop 0.7.2 · 서한 MCP 업무 대화

## 연결 범위

서한 시범 서버 `fb46f7d`의 월별 집계를 읽는 기능이다. **업무 대화 → 서한 지표** 또는 **환경설정 → 플러그인 → 내 연결 → 서한 MCP → 업무 대화에서 조회**로 시작한다. 목록에 노출할 서버는 서한 관리자가 승인한다. 외부 AI, 보고서 로그인, 보고서 저장소에 MCP 인증 정보를 보내지 않는다. 사내 보고서·일반 질문을 사용하려면 기존 보고서 API와 채팅 주소를 별도로 설정한다.

| 업무 대화에서 입력할 예시 | MCP 도구 | 결과 |
|---|---|---|
| 서한 MCP 지표 목록 | `seohan_catalog` | 계정이 볼 수 있는 범위·지표·월·마감 상태·한국 기준 시각 |
| 서한 MCP A 2025-11 공정불량 2025-10 비교 | `seohan_query` | 11월과 10월 집계, 두 월 모두 마감된 경우의 증감 |
| 2025년 11월 A라인 공정불량을 10월과 비교해 줘 | `seohan_query` | 승인된 연결에서 위와 같은 조회 |
| 서한 MCP A 2025-11 출하 실적 | `seohan_query` | 출하 실적, 백만원 단위 |
| 서한 MCP A 2025-11 NCR | `seohan_query` | 접수·진행중·반려·완료 건수 |
| 서한 MCP 계산 근거 | `seohan_detail` | 같은 대화의 직전 조회 시점 근거. 공정불량은 불량 수와 투입 수 표시 |

질문은 예시다. 현재 계정이 조회할 수 있는 실제 범위와 마감 월로 바꾼다. **서한 MCP**를 앞에 쓰면 승인 설정이 없어도 AI 질문으로 넘어가지 않는다. 식별자 자체에 ‘라인’이나 날짜가 들어 있으면 `서한 MCP 범위="A라인" 2025-11 공정불량 조회`처럼 입력한다. 조회 범위는 64자 이내의 문자, 숫자, 점, 밑줄, 하이픈을 지원한다. 이 도구로 실시간 LMS나 SPC 원시 행을 검색할 수 없다.

## 현장 연결 준비

0.7.2 서한 서버 전용판은 보고서와 채팅 접속 주소를 미리 적용합니다. 내부 MCP 승인에는 각 서비스와 별개로 전용 게이트웨이·로그인 발급자·앱 등록과 서버의 계정별 범위가 필요합니다. 관리자가 배포한 기존 앱 설정 폴더의 `mcp-policy.json`이 우선합니다. 그 파일이 없을 때만 실행 파일 옆의 `seohan-policy.json`을 확인합니다. 이 파일은 아래와 같은 단일 서한 OAuth 항목으로 서명해야 합니다. 일반 MCP 또는 실행 프로그램은 이 경로로 추가할 수 없습니다. 서명 키가 일치하면 정책 변경 때 앱 재빌드가 필요하지 않습니다. 기존 정책이 만료됐거나 손상됐다면 해당 정책부터 교체해야 합니다.

1. 서한 관리자가 승인한 단일 워커 서버에 월별 시험 자료와 직원별 권한을 넣는다. `grants.json`의 조직, 사용자, 앱, 사번 키, 허용 범위, 지표, 버전, 만료를 점검한다. 빈 배열로는 업무 수치를 검증할 수 없다. 이 시제품은 자동 인사 연동과 토큰 폐기·감사 체계가 없어 승인된 시험 범위에서만 사용한다.
2. HTTPS 게이트웨이에서 `/api/chat/seohan-mcp` 및 `/.well-known/oauth-protected-resource/api/chat/seohan-mcp`를 서한 MCP에 전달한다. 미인증 MCP 요청은 401과 인증 안내, 메타데이터는 200 JSON과 정확한 resource, authorization_servers, scopes_supported를 반환해야 한다. HTML이나 그룹웨어 로그인으로 보내는 리디렉션은 허용하지 않는다. 로컬 포트 8015를 외부에 직접 열지 않는다.
3. 인증 공급자에 Desktop용 공개 OAuth 클라이언트를 등록한다. 승인한 인증 원점의 `/.well-known/oauth-authorization-server` 또는 `/.well-known/openid-configuration`이 S256과 같은 원점의 인가·토큰 주소를 제공해야 한다. 아래 예시의 등록 콜백은 `http://127.0.0.1:41791/factor/seohan/callback`이다. 주소와 포트는 앱 정책과 일치시킨다. 비밀키를 배포하지 않는다.
4. 서한 MCP는 리소스 URL과 일치하는 대상, 발급자, 유효기간, RS256 서명, 조직·사용자·앱을 확인한다. 로그인 요청은 `catalog:read metrics:read evidence:read`만 요청한다. 실제 발급된 계정과 조직별 권한이 서버 정책과 일치해야 한다.
5. 서명 담당자가 아래 예시의 주소와 클라이언트 ID를 실제 승인값으로 교체하고 기존 승인 목록에 병합한다. 검증용 앱과 같은 공개키에 대응하는 키로 기존 서명 도구를 실행한다. **개인키와 실제 토큰을 채팅이나 배포 묶음에 첨부하지 않는다.**

```json
[
  {
    "name": "서한 MCP",
    "server": { "type": "http", "url": "https://gateway.example.com/api/chat/seohan-mcp" },
    "readOnlyTools": ["seohan_catalog", "seohan_query", "seohan_detail"],
    "seohanOAuth": {
      "issuer": "https://login.example.com",
      "clientId": "client_example",
      "port": 41791
    }
  }
]
```

```powershell
node scripts/mcp-admin.mjs approved.local.json mcp-policy.json 7
```

기존에 배포한 다른 도구가 있다면 해당 항목을 그대로 포함해야 한다. 검증 PC에는 서명된 `mcp-policy.json`만 `%APPDATA%\kr.io.factor.workspace.seohan.verify\`에 배치한다. **내 연결 → 정책 새로고침**을 누른다. 서명된 OAuth 항목은 한 개만 허용한다. 구형 앱은 새 정책 필드를 거부하므로 새 실행 파일과 함께 적용한다. 프로그램 서명과 정책 서명은 별개다.

## 로그인 전 경로 점검

**환경설정 → 플러그인 → 내 연결 → 서한 MCP → 연결 점검**을 선택한다. 승인된 경로의 미인증 응답, 공개 인증 문서, 인증 서버의 S256 지원을 확인한다. 로그인 창을 열거나 토큰·사번·질문을 보내지 않는다. 경로 점검이 성공해도 현장 계정의 권한과 원천 수치는 업무 대화에서 따로 확인한다.

관리자는 서명 전에 검증판 실행 파일로도 점검할 수 있다. 아래 두 예시 주소는 승인된 실제 값으로 바꾼다. 인증 서버 주소를 생략하면 MCP 경로와 공개 인증 문서까지만 확인하고 문서에 적힌 서버로 자동 접속하지 않는다. 조회와 설정 저장은 수행하지 않는다.

```powershell
$gateway = 'https://gateway.example.com/api/chat/seohan-mcp'
$issuer = 'https://login.example.com'
$app = (Resolve-Path -LiteralPath '.\FACTOR Seohan Verify.exe').Path
$result = Start-Process -FilePath $app -ArgumentList @('--check-seohan-gateway', $gateway, $issuer) -WindowStyle Hidden -PassThru -Wait
$result.ExitCode
```

| 종료 코드 | 확인 결과 |
|---|---|
| 0 | MCP 경로와 인증 서버의 공개 설정 확인 |
| 10 | 인증 서버 주소를 생략하여 MCP 경로와 리소스 문서만 확인 |
| 11 | 검증판 여부, HTTPS 주소, 경로 또는 인자 확인 필요 |
| 12 | 사내망·인증서 확인 필요 또는 18초 제한 초과 |
| 13 | 웹 페이지나 리디렉션이 반환됨 |
| 14 | MCP 경로가 404를 반환함 |
| 15 | 미인증 요청에 필요한 401과 Bearer 인증 안내가 일치하지 않음 |
| 16 | 리소스 문서의 주소 또는 범위 불일치 |
| 17 | 지정한 인증 서버가 리소스 문서와 다름 |
| 18 | 인증 서버의 공개 문서, 인가·토큰 주소 또는 S256 지원 확인 필요 |

## 실행과 오류 확인

- 요청마다 앱과 Windows에서 대상과 인자를 확인한다. 브라우저 인증은 최대 2분 동안 기다린다. 브라우저에 남은 계정은 공용 PC에서 반드시 확인한다. OAuth 코드는 로컬 루프백으로만 받고 액세스 토큰은 Rust에서 한 요청에만 사용한다. 토큰과 전체 OAuth URL을 로그에 남기지 않는다.
- 실제 도구의 입력 형식, 읽기 전용 표시, 서명 정책, 요청 시점의 세션이 맞아야 한다. AI가 제안한 도구, 수동 Bearer 입력, Cloud에서는 이 전용 연결을 호출하지 않는다.
- 같은 대화에서 조회 후 최대 30분 동안 근거를 참조한다. 서버에서 같은 계정·앱·권한 버전인지 확인한다. 로그인 세대가 바뀌거나 대화를 지우면 참조도 폐기한다. 앱에 열린 답변을 남기지 않으려면 공용 PC를 떠나기 전에 대화를 지우고 창을 닫는다.
- 원천 자료와 월, 범위, 기준 시각, 단위 및 증감을 대조한다. PPM은 불량 수와 투입 수로 검산한다. 미마감·누락 값은 0으로 간주하지 않는다. 로그인 거절, 권한 밖 라인, 변경·만료된 승인 설정도 확인한다.
- 게이트웨이 부재, 실제 로그인 미검증, 원천 미대조는 각각 별도의 미완료 항목이다. 시범 서버의 시험 성공만으로 세 항목을 통과 처리하지 않는다.

## 격리 시험 재현

`FACTOR_SEOHAN_MCP_ROOT`를 해제한 `seohan-mcp-fb46f7d-20261213` 패키지 경로로, `FACTOR_SEOHAN_PYTHON`을 시범 서버 의존성이 설치된 Python 3.11 실행 파일로 지정한다. 기존 프로젝트의 Rust·Node 의존성과 Microsoft Edge가 필요하다. 첫 Rust 빌드 전에 프로젝트의 `dist/profile.json`을 준비한다.

```powershell
. ./scripts/dev-env.ps1
npm run test:seohan
# desktop:verify 빌드 후에는 배포에 사용한 dist를 그대로 검사할 수 있다.
npm run test:seohan -- --dist
```

시험은 원본 18개 파일의 해시를 확인하고, 합성 자료와 임시 인증서로 로컬 HTTPS 서버를 시작한다. 실제 Vue 업무 대화, 서명 검증, Rust PKCE 교환과 rmcp, 원본 FastMCP 세 도구를 사용한다. Tauri IPC, Windows 확인 창, 사용자 브라우저와 인증 공급자는 시험용 대체 경로를 사용한다. 사용자 정책·인증서 저장소에 쓰지 않는다. 결과와 캡처는 `.cache/seohan070/interop`에 생성된다.

참고 문서는 [MCP 인증 규격](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)과 [WorkOS Connect 공개 OAuth 앱](https://workos.com/docs/authkit/connect/oauth)이다.

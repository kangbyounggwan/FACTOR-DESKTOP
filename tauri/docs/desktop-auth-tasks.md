# FACTOR Desktop 0.10.18 사용과 배포

## 대화와 일정

앱을 열면 FACTOR 로그인 화면이 나옵니다. 이메일로 로그인하거나 표시된 소셜 계정을 고릅니다. 브라우저에서 인증한 경우 앱으로 돌아오면 됩니다. 회사 연결이 없어도 FACTOR에서 질문에 답하고 요약, 번역, 작성, 후속 질문을 처리합니다.

| 입력 예시                                            | 앱에서 확인할 결과                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| 회의록을 정리하는 요령을 알려 줘                     | FACTOR가 바로 답변을 시작하고 실제로 받은 글을 차례로 표시                  |
| 세 가지로 줄여 줘                                    | 같은 대화의 앞 문답을 반영                                                  |
| 내일 오전 9시에 보고서 확인 추가해 줘                | 오른쪽 오늘 할 일의 **예정**에 한 건 추가                                   |
| 매일 오전 10시에 설비 점검 알려 줘                   | 지정한 시간에 반복 알림. 오늘 시각이 지났으면 내일부터 시작                 |
| 내일 오후 2시에 고객 미팅이 있어                     | 일정 후보를 제안. 직접 **할 일에 추가**를 선택해야 저장                     |
| 목표 1,000개 실적 783개 달성률과 잔여 수량 계산해 줘 | PC 안에서 78.3%와 217개 계산                                                |
| 오늘 생산 실적을 조회해 줘                           | FACTOR 대상에서는 기업 연결을 안내. 사용자가 대상을 정해 전송할 때까지 보류 |

입력창에서 대상을 바꾸면 작성 중인 문구도 분리됩니다. 기업 인증에 실패하거나 응답을 받지 못해도 일반 대화에 같은 질문을 자동으로 보내지 않습니다. 실제 자료를 묻는 대표 표현을 앱이 미리 걸러 내지만 모든 기밀 문장을 판별할 수는 없습니다. 전송하기 전에 대화 대상과 내용을 확인하세요.

- **웹을 연결하기 전 일정 보관**. 날짜를 지정한 예정, 시각이 있는 일과 반복 일정은 이 PC의 Windows 사용자와 FACTOR 계정별로 나누어 Windows DPAPI로 보호합니다. 같은 로그인 조합을 공유하면 같은 일정이 보입니다. 제목만 넣은 오늘 할 일은 창을 닫거나 로그아웃하면 지워집니다. 알림은 앱 실행 중에 표시되며 외부 달력과 동기화하지 않습니다.
- **일정 제안**. 사용자의 명확한 등록 지시와 사용자가 누른 추가 버튼만 로컬 쓰기 도구 `add_today_task`를 실행합니다. 날짜, 시각, 같은 일정의 존재와 로그인 세션을 실행 직전에도 확인합니다. 모델의 `propose_today_task`는 후보 한 건만 제안합니다. 기업 MCP가 반환한 카드 안의 도구 호출이나 일정은 실행하지 않습니다.
- **연결 해제**. 환경설정에서 기업 연결을 해제하면 그 연결의 인증과 대화, 초안을 정리합니다. 개인 대화와 일정은 유지됩니다. FACTOR 로그아웃은 현재 창의 대화와 로그인 세션을 정리합니다. 서버에 별도로 저장된 기존 리포트 이력은 삭제하지 않습니다.

## 리포트 웹과 같은 할 일 보기

1. FACTOR Desktop과 사번 인증을 지원하는 리포트 웹에 본인 계정으로 각각 로그인합니다. 오른쪽 **오늘 할 일**을 엽니다.
2. 데스크톱에서 **리포트 웹 연결**을 누르고 연결 코드를 만듭니다. 5분 안에 웹의 **데스크톱 연결**에 12자리 코드를 입력합니다.
3. 웹에 나타난 6자리 확인번호를 데스크톱에 입력합니다. 양쪽에 **자동 동기화 중**이 표시되면 연결이 끝납니다. 두 화면에 직접 로그인한 본인만 번호를 입력하세요. 확인번호를 5회 틀리면 새 코드가 필요합니다.
4. 처음에는 양쪽의 현재 목록을 합칩니다. 제목·날짜·시각·반복 여부가 같으면 한 건으로 합치고 완료 상태를 반영합니다. 100개까지 저장하며, 시간 없는 오늘 할 일도 공유합니다. 알림은 각 기기의 현지 시각을 기준으로 앱이나 웹을 열어 둔 동안에 표시합니다.
5. 변경은 바로 전송합니다. 다른 기기의 변경은 열린 화면에서 통상 5초마다, 백그라운드에서는 20초마다 확인합니다. 절전이나 네트워크 상태에 따라 더 늦어질 수 있습니다. 창을 다시 활성화할 때도 확인합니다.

일정 제목과 시간, 반복, 완료, 알림 상태만 공유합니다. 채팅, 보고서, 기업 MCP 인증은 연결되지 않습니다. 로그인 이름이나 이메일을 비교해 임의로 합치지 않습니다. 이미 연결된 뒤 다른 기기로 접속하면 그 계정의 공유 목록을 표시합니다. 새 기기의 이전 목록을 자동으로 다시 올리지 않습니다.

- **일정 변경 확인**을 누르면 양쪽에서 같은 항목을 다르게 고친 내용을 비교할 수 있습니다. 이 기기 변경 또는 서버 변경을 선택하세요. 다른 항목의 변경은 남습니다. 한쪽에서 제목을 바꾸고 다른 쪽에서 완료한 경우는 자동으로 합쳐집니다.
- **동기화 재시도 필요**가 표시되면 변경을 저장할 때까지 창을 열어 두세요. 연결이 돌아오면 다시 전송합니다. 저장 전 강제 종료하거나 계정이 만료되면 미전송 변경은 사라질 수 있습니다.
- **자동 동기화 중 → 연결 해제**를 누르면 양쪽에서 연결 전의 각자 목록으로 돌아갑니다. 이전에 시간 없이 추가한 일은 원래 창의 수명까지만 유지됩니다. 같은 두 계정을 30일 안에 다시 연결하면 공유 목록을 복원합니다. 연결이 끊긴 동안의 개인 목록은 복원된 목록과 다시 합치지 않습니다. 30일이 지난 다음에는 공유 목록이 만료되고 새로운 연결로 처리됩니다.
- 서버 설정을 사용할 수 없으면 각 기기의 할 일과 FACTOR 기본 대화는 독립적으로 사용할 수 있습니다. 익명 웹에는 계정 연결 버튼이 없습니다.

### 관리자 설정

일정 동기화는 별도 서버가 필요합니다. 비공개 배포 패키지에서 제공하는 저장소와 보고서 서비스 연결을 먼저 구성하세요. 서버 키, 서명 정보, 데이터베이스 설정을 데스크톱 소스 또는 클라이언트 공개 환경 설정에 넣지 마세요.

## 로그인 설정

빌드 담당자는 계정 서버의 공개 주소와 공개 클라이언트 키만 사용합니다. `FACTOR_AUTH_URL`과 `FACTOR_AUTH_PUBLISHABLE_KEY`를 함께 지정하거나, `FACTOR_AUTH_ENV`로 `VITE_SUPABASE_URL`과 `VITE_SUPABASE_PUBLISHABLE_KEY` 또는 기존 `VITE_SUPABASE_ANON_KEY`가 있는 공개 설정 파일을 지정합니다. 관리자 키, 모델 키, DB 비밀번호, 회사 토큰을 클라이언트에 넣지 마세요.

1. FACTOR 인증 프로젝트에서 [소셜 로그인 제공자](https://supabase.com/docs/guides/auth/social-sign-in)를 등록하고 활성화합니다. 각 제공자 콘솔에는 해당 프로젝트가 안내하는 Auth 콜백을 등록합니다.
2. 인증 프로젝트의 [앱 복귀 주소 허용 목록](https://supabase.com/docs/guides/auth/redirect-urls)에 `http://127.0.0.1:41792/factor/desktop/*`를 추가합니다. 앱은 매 로그인마다 임의 경로를 생성하고 [PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow)로 한 번만 코드를 교환합니다. 이 포트는 브라우저 복귀 전용입니다.
3. Google, Microsoft, Apple, 카카오, GitHub, LinkedIn, Slack 등은 서버의 허용 목록을 읽어 버튼으로 표시합니다. [사용자 지정 공급자](https://supabase.com/docs/guides/auth/custom-oauth-providers)는 해당 서버의 설정을 먼저 완료한 뒤 `FACTOR_AUTH_CUSTOM_PROVIDERS=custom:naver,custom:line`처럼 빌드에 등록합니다. 이름만 입력해도 공급자가 활성화되지는 않습니다.
4. 일반 사용자 로그인이 필요합니다. 익명 세션과 이메일 없는 계정은 허용하지 않습니다. 현재 검증판은 등록된 다중 인증 수단이 있는 계정을 차단합니다. 인증 단계를 건너뛰지 않습니다. 인증 토큰은 Rust 프로세스 메모리에만 둡니다. 소셜 로그인과 기업용 MCP 인증은 서로 별개입니다.

## 기업 서버 승인

앱은 회사 정보가 없는 상태로 시작합니다. 공통판에 회사 서버를 추가하려면 빌드할 때 Ed25519 공개키 `FACTOR_COMPANY_POLICY_PUBLIC_KEY`를 64자리 소문자 16진수로 지정합니다. 서명 담당자만 개인키를 보관합니다. 승인 파일에 인증 정보를 넣지 않습니다. 회사는 서로 다른 전용 HTTPS 주소를 사용합니다.

아래는 승인 대상 두 종류를 함께 넣은 `approved.json` 예시입니다. 실제 승인된 항목만 남기고 주소와 공개 클라이언트 ID를 해당 조직의 값으로 바꾸세요.

```json
[
  {
    "name": "예시 기업",
    "server": { "type": "http", "url": "https://factory.example.com/mcp" },
    "readOnlyTools": ["ask_factory"]
  },
  {
    "name": "서한 지표",
    "server": {
      "type": "http",
      "url": "https://gateway.example.com/api/chat/seohan-mcp"
    },
    "readOnlyTools": ["seohan_catalog", "seohan_query", "seohan_detail"],
    "seohanOAuth": {
      "issuer": "https://login.example.com",
      "clientId": "desktop_client",
      "port": 41791
    }
  }
]
```

```powershell
node scripts/mcp-admin.mjs --company approved.json mcp-policy.json 7 D:\private\desktop-admin.pem
```

- **서명과 위치**. 위 명령은 공통판용 7일 정책을 만듭니다. 허용 기간은 1~90일입니다. 검증판은 `%APPDATA%\kr.io.factor.workspace.desktop.local\mcp-policy.json`, 운영 공통판은 `%APPDATA%\kr.io.factor.workspace.desktop\mcp-policy.json`을 읽습니다. 기존 리포트 호환판 정책은 `--company` 없이 별도로 서명합니다. 다른 판의 서명은 받아들이지 않습니다.
- **기업 데이터 MCP**. **MCP 및 플러그인**은 위에 **사용 중인 MCP · 도구**, 아래에 **연결할 수 있는 MCP**를 둡니다. **정책 새로고침** 뒤 아래 목록의 회사 행에서 연결합니다. 토큰 방식은 **연결**을 누르고 회사가 발급한 접근 토큰을 입력해 **연결 확인**을 누릅니다. 연결한 회사는 위 목록으로 옮겨지고 **대화에서 조회**로 입력창 대상을 바로 고릅니다. 연결 해제는 행의 ⋯ 메뉴에서 고르고 같은 행에서 한 번 더 확인합니다. 서버는 무인증 초기화를 401로 거부하고 인증 후 도구 목록과 `ask_factory(question)`를 제공해야 합니다. 등록 시 업무 질문은 보내지 않습니다. 앱은 **한 번에 한 회사**의 토큰을 메모리에 유지합니다. 다른 회사로 바꾸려면 먼저 연결을 해제합니다.
- **서한 지표 MCP**. 브라우저에서 연결을 누르고 Windows에서 지표 읽기 범위를 한 번 허용한 뒤 본인 계정으로 인증합니다. 해당 조직의 승인 범위와 월별 집계만 읽습니다. 연결 후 입력창에서 **서한 지표**를 고르고 ‘서한 MCP 지표 목록’을 입력합니다. ‘서한 MCP A 2025-11 공정불량 2025-10 비교’의 A와 월은 실제 허용 범위를 따릅니다. 승인된 월별 집계를 사용하며 원천 DB에서 임의 질의를 실행할 수 없습니다.
- 회사에 직접 질문하면 연결할 때 허용한 읽기 도구를 사용합니다. 일반 FACTOR 대화의 사내 질문을 자동 조회하려면 별도로 한 번 허용합니다. 도구가 읽기 전용 표시를 제공하지 않는 이전 서버는 질문별로 확인합니다. 읽기 전용 표시가 사라지거나 입력 형식이 바뀌면 기존 허용으로 실행하지 않습니다.
- 개인 Claude에서는 서명 정책에 지정된 읽기 도구만 첫 조회 때 한 번 허용합니다. 이 허용은 연결을 끊거나 회사 데이터 조회를 끄면 지워집니다. 공통 FACTOR 대화로 회사 응답을 전달하지 않습니다. 일반 플러그인은 기존처럼 실행할 때 확인합니다.

### 조회 결과 확인과 보고서 초안

1. **지표 목록**에서 허용된 범위와 월, 마감 상태를 확인합니다. 예를 들어 범위 A의 두 달이 마감된 경우 ‘2025년 11월 A라인 공정불량을 10월과 비교해 줘’라고 입력합니다.
2. 월별 공정불량과 출하 실적은 두 값과 증감을 보여 줍니다. NCR은 접수·진행중·반려·완료를 구분합니다. 앱은 월, 단위, 원천과 기준 시각을 검사하고 증감과 공정불량 계산을 대조합니다. 마감 전, 자료 없음, 투입량 0으로 산출할 수 없는 경우에는 비교 막대를 만들지 않습니다. 긴 소수나 큰 금액은 표에서 원래의 정밀도를 유지합니다.
3. **계산 근거 질문하기**를 누르고 전송하면 불량 수량과 투입 수량을 확인할 수 있습니다. **서한 지표**는 등록할 때 읽기 범위를 한 번 허용합니다. 연결 중에는 허용된 지표에 한해 매번 묻지 않습니다. 계산 근거는 같은 계정과 대화에서 원래 조회 후 30분 이내에 요청합니다.
4. **보고서로 만들기**를 누르면 검산한 표와 막대를 오른쪽 초안에 복사합니다. 지표 목록이 120행을 넘으면 화면은 일부만 표시하고 복사와 초안에는 전체 목록을 글로 담습니다. 초안은 이 창에서만 유지되며 직접 인쇄하거나 PDF로 저장할 수 있습니다.

## 로컬 서버와 Windows 앱 만들기

Windows x64, WebView2, Node.js 22.16 이상, Rust stable MSVC, Visual Studio C++ 빌드 도구와 Python 3.10 환경을 사용합니다. 아래 명령은 저장소 루트 기준입니다. `.cache`와 출력 폴더를 공유하는 빌드는 하나씩 실행합니다. 기업 차트를 묶는 빌드에는 고정한 FACTOR Report 차트 자료가 필요합니다. 이 빌드는 리포트 화면과 사내 서버를 배포하지 않습니다.

```powershell
. .\scripts\dev-env.ps1
npm.cmd ci
python -m venv .cache\desktop-py
$py = (Resolve-Path .cache\desktop-py\Scripts\python.exe).Path
& $py -I -B -m pip install -r integrations/factor-mes/requirements-desktop.txt
& $py -I -B -X utf8 integrations/factor-mes/check_common_chat.py
$env:FACTOR_AUTH_ENV = 'D:\settings\public.env'
$env:FACTOR_REPORT_REPO = 'D:\repos\factor-report'
npm.cmd run bootstrap
node scripts/mcp-admin.mjs --init-verify
$tls = '.cache\desktop-tls'
& $py -I -B -X utf8 integrations/factor-mes/common_local.py prepare --tls $tls
$env:FACTOR_CHAT_LOCAL_CA = (Resolve-Path "$tls\ca.der").Path
npm.cmd run desktop:factor-local
npm.cmd run pack:factor-local
```

`--init-verify`는 로컬 개발용 서명키가 없을 때 처음 한 번 준비합니다. 관리자가 별도로 발급한 공개키를 지정했다면 생략합니다. `prepare`는 매번 새 폴더에 유효기간 30일의 개발용 인증서를 생성합니다. 재사용할 때는 이 단계를 생략합니다. 만료 시 새 폴더를 만들고 새 공개 인증서로 앱을 다시 빌드합니다. Windows의 신뢰 저장소를 바꾸지 않습니다.

```powershell
$exe = 'artifacts\factor-local-0.10.0\FACTOR Desktop.exe'
$server = 'integrations/factor-mes/common_local.py'
$opts = @('--tls', $tls, '--desktop', $exe, '--public-env', $env:FACTOR_AUTH_ENV, '--model-env', 'D:\private\model.env')
& $py -I -B -X utf8 $server check @opts
& $py -I -B -X utf8 $server run @opts
```

`model.env`는 로컬 서버가 읽는 별도 파일입니다. `ANTHROPIC_API_KEY`를 설정합니다. 모델은 `FACTOR_CLAUDE_MODEL`, 기존 `CLAUDE_MODEL_SYNTH`, 기본값 `claude-opus-5-5` 순으로 결정합니다. `check`는 앱 지문과 전용 인증서를 확인하고 인증되지 않은 요청이 거부되는지 검사합니다. `run`은 이 검사 후 실행 파일을 열고 창이 닫히면 서버를 종료합니다. `127.0.0.1:41793`이 이미 사용 중이면 기존 프로세스를 종료하지 않고 시작을 거부합니다. 일반 대화 전송 시 모델 사용료가 발생할 수 있습니다.

### 이 PC에서 다시 실행하기

처음 한 번 다음 명령을 실행하면 서버와 앱을 함께 시작하는 바로가기가 생성됩니다. 위의 점검과 같은 파일을 지정합니다. 실행 중인 로컬 앱이 있으면 닫은 뒤 실행하세요.

```powershell
& .\scripts\New-LocalShortcut.ps1 -Python $py -Tls $tls -PublicEnv $env:FACTOR_AUTH_ENV -ModelEnv 'D:\private\model.env'
```

Supabase 일정까지 검증하려면 바로가기 생성 명령에 `-TaskEnv 'D:\private\tasks.env'`를 추가합니다. `common_local.py`를 직접 실행할 때는 `--task-env`에 같은 파일을 지정합니다. 파일에는 위 표의 FACTOR 일정 변수만 넣고 개발 전용 저장 공간을 지정하세요. `model.env`에 이미 같은 프로젝트의 `SUPABASE_URL`과 서버용 `SUPABASE_KEY`가 있으면 일정 파일에서 `FACTOR_TASK_SUPABASE_KEY`를 생략하고 `FACTOR_TASK_USE_SERVER_ENV=1`로 재사용할 수 있습니다. 바로가기 생성 시 일정 서비스의 `health` 응답을 확인합니다. 리포트 서버의 시작 환경에는 표의 리포트 변수 세 개만 별도로 적용하세요.

이후에는 탐색기에서 **artifacts → FACTOR Desktop 0.10.0 - Local**을 두 번 클릭합니다. 바로가기에는 이 PC의 파일 경로만 들어갑니다. 폴더나 Python 환경을 옮겼다면 위 명령으로 다시 만드세요. 다른 PC에서는 해당 컴퓨터의 인증서와 서버 설정이 필요합니다. ZIP에는 이 바로가기와 서버 설정이 포함되지 않습니다.

## 공통 API와 하네스

- `integrations/factor-mes/common_chat.py`는 `POST /api/chat/desktop/v1/stream`을 제공합니다. FACTOR의 [로그인 사용자 확인](https://supabase.com/docs/reference/javascript/auth-getuser) 후 회사 ID 없이 실행합니다. 계정당 동시 요청 1개, 분당 12회, 같은 요청 ID는 180초간 중복 차단합니다. 한 프로세스에서 최대 32건을 처리합니다. 다중 프로세스 배포 시 공유 한도 관리가 필요합니다.
- `common_chat_graph.py`는 [LangGraph](https://docs.langchain.com/oss/python/langgraph/graph-api)에서 먼저 [도구와 참고 자료를 선택](../integrations/factor-mes/CONTEXT-PLANNING.md)합니다. [Claude 스트리밍](https://platform.claude.com/docs/en/build-with-claude/streaming)은 한 번이며, 확인 질문·일정 제안·개인 기준 제안 중 최대 한 건을 처리합니다. DeepSeek에서 가져온 하네스는 호출 순서, 시도 횟수와 종료를 관리합니다. 기본 응답 모델은 Claude Opus 5.5(`claude-opus-5-5`)입니다. 서버의 `FACTOR_CLAUDE_MODEL`로 변경할 수 있습니다. 실패 후 중복 생성이나 대화 기록을 이용한 기업 조회는 하지 않습니다.
- [PC의 LangGraph](https://docs.langchain.com/oss/javascript/langgraph/graph-api)는 `src/task-graph.ts`에서 실행합니다. 입력을 검증하고 직접 등록할 요청과 확인할 후보를 나눕니다. 계정과 일정 저장소는 그래프 입력 인자로 받지 않습니다. 업무 대화와 일정 작업은 리포트 서버 없이도 동작합니다.
- 운영 공통판은 `https://api.factor.io.kr/api/chat/desktop/v1/stream`을 사용하도록 구성됩니다. 이 문서는 운영 반영 절차를 위한 안내이며 로컬 시험에서는 해당 서비스에 배포하지 않습니다. 운영 서버에는 `FACTOR_AUTH_URL`, `FACTOR_AUTH_PUBLISHABLE_KEY`, `ANTHROPIC_API_KEY`와 선택 항목 `FACTOR_CLAUDE_MODEL`을 설정합니다. 예를 들어 `integrations/factor-mes`에서 `python -m uvicorn common_chat:from_environment --factory --host 127.0.0.1 --port 41793 --no-access-log`로 시작하고 지정한 경로만 HTTPS 프록시에 연결합니다. 응답 버퍼링과 캐시, 본문 및 토큰 로깅을 끄고 스트리밍을 허용합니다.
- 기본 빌드 `npm.cmd run desktop`에는 로컬 전용 인증서나 회사 주소를 고정하지 않습니다. 공통판의 공개 정책 키가 없으면 기업 등록은 비활성 상태가 됩니다. `npm.cmd run desktop:seohan-local`은 별도의 호환성 시험을 위한 명령입니다.

## 확인 명령

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:common
cargo test --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol --all-targets -- -D warnings
npm.cmd run test:native
$env:FACTOR_TEST_PYTHON = $py
npm.cmd run test:native:local
```

웹뷰 자동화에는 Playwright Chromium 또는 Edge가 필요합니다. `npm.cmd run test:native`는 로컬 릴리스 EXE의 로그인 진입과 미인증 요청 거절을 확인하며 실제 계정을 만들거나 로그인하지 않습니다. `tests/desktop-access.mjs`의 회사·소셜 제공자 응답은 모의 자료입니다. `tests/seohan-chat.mjs --common`은 별도 준비한 고정 FastMCP 소스와 테스트 계정으로 브라우저 인증과 월별 조회를 비교합니다. 실제 사내 서비스와 운영 소셜 계정은 별도 검증 대상입니다.

`test:native:local`은 위에서 지정한 공개 인증서로 시험용 Rust 바이너리를 컴파일해 임시 WebView2 프로필, 시험 계정, 로컬 HTTPS 서버와 실제 LangGraph를 사용합니다. Google·Microsoft·Apple·카카오·GitHub는 시험 발급자로 OAuth 요청과 복귀 주소, PKCE 코드 교환, 취소와 거부, 계정 표시와 로그아웃을 검사합니다. 실제 브라우저의 제공자 동의 화면과 계정은 사용하지 않습니다. 기본값은 모의 모델입니다. 실제 Claude 호출이 승인된 경우에만 `npm.cmd run test:native:local -- --live-ok-file D:\private\model.env`를 실행합니다. 이 선택 검사는 고정된 문구로 OK 응답을 한 번만 요청하며 모델 사용료가 발생합니다.

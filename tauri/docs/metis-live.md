# 메티스라이브 실시간 모델 검토

2026년 12월 18일 · FACTOR Desktop 0.10.18 · Windows

## Gemini Live 1 연결

1. FACTOR에 로그인한 뒤 **환경설정 → 메티스라이브**에서 **Google AI Studio 열기**를 누릅니다. [Google AI Studio](https://aistudio.google.com/api-keys)에서 발급한 프로젝트 API 키를 앱의 **Gemini API 키** 입력칸에만 넣고 **확인하고 연결**을 누릅니다. Google 로그인 비밀번호나 FACTOR 비밀번호는 사용하지 않습니다.
2. **연결 확인됨**은 Google이 모델과 세션 설정을 받아들였다는 뜻입니다. 확인용 연결은 바로 닫습니다. **키 등록됨**은 이 PC에 해당 계정의 키가 있다는 뜻입니다. **연결 확인**으로 유효성을 다시 검사합니다. 두 동작 모두 영상과 음성을 보내지 않습니다.
3. **화면 없이 응답 테스트**를 누르면 짧은 한국어 인사를 요청하고 Google의 실제 답변 자막을 표시합니다. 이 테스트에는 API 비용이 발생할 수 있습니다. 대화 이력이나 업무 문서는 사용하지 않습니다.
4. **마이크**와 **답변 듣기**는 기본적으로 꺼져 있습니다. 필요한 항목만 켠 뒤 **창 선택 후 시작**을 누릅니다. Windows 창 선택기에서 공유해도 되는 앱 창 한 개를 선택합니다. 전체 모니터, 브라우저 탭, 시스템 소리는 지원하지 않습니다. 선택을 취소하면 라이브를 시작하지 않습니다.

**창에 보이는 내용은 가려지지 않습니다.** 비밀번호, 개인정보, 기밀이 보이는 창은 공유하지 마세요. 공유를 시작하면 선택한 창의 영상, 직접 입력한 질문, 켠 경우에만 마이크 음성이 Google에 전송됩니다. PC에서 글을 검토할 때 쓰는 비밀번호 칸 제외와 숫자 가리기는 영상에 적용되지 않습니다.

## 15분 제한과 연장

- 같은 영상 프레임이 이어지면 5초 간격으로만 다시 보냅니다. 화면이 바뀌거나 사용자가 질문하면 다음 캡처를 보냅니다. 화면 전송은 초당 최대 한 장이며, 만료 시간과 연장 방식은 그대로입니다.

- 화면 모서리에 남은 시간, 마이크 상태, 자막 및 **종료** 버튼이 있는 창이 뜹니다. 창 윗부분을 끌어 이동할 수 있습니다. 설정을 닫아도 공유는 유지되며 앱 상단의 **Gemini Live**로 다시 열 수 있습니다.
- 남은 시간이 1분 이하면 **15분 연장**이 표시됩니다. 누르지 않으면 15분에 종료합니다. 누른 뒤에는 만료 전까지 **연장 취소**로 되돌릴 수 있습니다.
- 연장을 선택하면 15분 경계에서 Google 연결을 닫고 같은 창과 음성 설정으로 새 연결을 엽니다. 이전 자막, 대기 중인 질문과 미디어를 새 세션으로 보내지 않습니다. 다음 연장도 직접 선택합니다.
- 한 세션에서 [Google의 문맥 압축](https://aistudio.google.com/docs/live-api/session-management#maximum-session-duration)을 사용합니다. 입력량이 많으면 15분 전에도 초반 맥락이 압축될 수 있습니다. 이 제한은 모든 장면의 보관이나 복원을 보장하지 않습니다.
- **종료**, 창 공유 중지, 로그아웃, 계정 변경 또는 연결 오류가 발생하면 공유를 마칩니다. 라이브 영상, 음성, 자막은 FACTOR의 대화·업무 스킬에 저장하지 않습니다. 로그인할 때 공유가 자동으로 다시 시작되지 않습니다.
- 키를 바꾸려면 공유를 종료하고 **키 변경**을 누릅니다. **연결 해제 → 키 삭제**는 이 PC의 현재 계정에 등록한 키를 지웁니다. Google 프로젝트의 키 폐기는 Google AI Studio에서 관리합니다.

## 모델 선택

한국어 업무 중 화면이 바뀌었을 때 필요한 내용만 먼저 알려주는 모델로 **Gemini Live 1**(`gemini-live-1`)을 권합니다. Google의 [Proactive Video](https://aistudio.google.com/docs/live-api/capabilities#proactive-video)는 질문이 없어도 화면 변화에서 도움이 필요한 상황을 찾아 개입할 수 있습니다. 기본값은 꺼짐이며 [지원 언어에 한국어](https://aistudio.google.com/docs/live-api/capabilities#supported-languages)가 포함됩니다. 어떤 상황에 개입할지는 확률적 판단이므로 실시간 경고의 유일한 근거로 두기는 어렵습니다.

| 모델 | 화면을 이해하는 방식 | 업무 적합성 |
| --- | --- | --- |
| [Gemini Live 1](https://aistudio.google.com/docs/live-api#choose-a-model) | 실시간 영상과 음성, 텍스트 질문, 화면 변화에 선제 반응 | 한국어 화면 코칭 우선 후보. 정식 모델이며 연동 방식에 따라 API의 안정화 단계가 다릅니다. |
| [Gemini Live Duplex 1](https://aistudio.google.com/docs/live-api/duplex) | 보고 들으면서 동시에 대화하고 끼어들 수 있음 | 영어 중심의 음성 동행에 적합합니다. v1beta이고 세션 중 독립적인 텍스트 질문을 넣는 기능에 제한이 있습니다. |
| [GPT-Live 1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1) | 실시간 음성·텍스트, 영상·이미지 입력 미지원 | 음성 대화용 후보입니다. 이 모델 자체만으로는 업무 화면을 보지 못합니다. |
| [GPT-Realtime 2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1) | 음성·텍스트와 정지 이미지 입력, 영상 입력 미지원 | 화면을 보려면 별도로 이미지를 입력해야 합니다. |
| [Claude 공개 API](https://platform.claude.com/docs/en/api/overview) | [이미지 분석](https://platform.claude.com/docs/en/build-with-claude/vision)과 메시지 응답 스트리밍 | 연속 화면과 음성을 함께 입력받아 선제적으로 응답하는 공개 LIVE 모델은 확인되지 않았습니다. |

[Gemini 4 Live](https://aistudio.google.com/docs/live-api/capabilities#proactive-video)도 선제 영상 안내를 지원합니다. Google은 [새로운 다국어 서비스에 Live 1을 권장](https://aistudio.google.com/docs/live-api#choose-a-model)합니다.

## 처리 경로

- Rust가 고정된 Google `BidiGenerateContent` 주소로 직접 연결합니다. 등록한 개인 키는 연결 검증 후 Windows DPAPI로 암호화해 FACTOR 계정별로 저장합니다. 실행 파일에 공용 키를 포함하지 않습니다.
- 선택한 창을 초당 최대 한 프레임씩 보냅니다. 작은 글씨나 짧게 열린 팝업을 놓칠 수 있습니다. Google의 선제 영상 기능을 켜고 [음성 응답의 자막](https://aistudio.google.com/docs/live-api/capabilities#response-modalities)을 표시합니다. 음성 재생과 마이크 입력은 별도로 선택합니다.
- FACTOR 일반 대화, Claude 선택 문구 검토, PC 검사, 녹화 스킬, 기업 MCP는 독립적으로 동작합니다. 화면에 표시된 지시나 모델 응답으로 결재·이체·입력 등의 도구를 실행하지 않습니다.
- 조직에서 사용하기 전에 [Google의 데이터 처리 조건](https://ai.google.dev/gemini-api/terms#paid-services)과 외부 전송 허용 범위를 확인하세요. 사용량은 [Google 프로젝트별 한도](https://aistudio.google.com/docs/rate-limits#gemini-live-1)를 따릅니다.

## 비용과 검증 범위

[Google 공개 단가](https://aistudio.google.com/docs/pricing#gemini-live-1)로 Live 1 영상 입력은 초당 한 장에서 분당 약 0.015달러, 음성 입력은 분당 0.005달러, 생성 음성은 분당 0.018달러입니다. 예를 들어 영상과 음성을 각각 10분 입력하고 답변 음성 2분이 생성되면 이 세 항목의 단순 합계는 약 0.236달러입니다. 실제 비용은 토큰 사용량, 문맥, 캐시, 추론, 도구 사용에 따라 달라집니다. 음소거해도 생성된 음성에는 비용이 발생할 수 있습니다.

[Duplex 1](https://aistudio.google.com/docs/models/gemini-live-duplex-1#pricing)의 음성·영상 세션은 초당 한 장에서 분당 0.105달러입니다. 연결해 둔 10분의 기본 비용은 1.05달러이며 추가 추론과 검색은 별도입니다.

Windows용 공통판 빌드 후 `node tests/run-native-local.mjs --gemini`는 별도 테스트 프로필에서 합성 화면, 무음 입력 및 로컬 WebSocket으로 연결·자막·만료·로그아웃을 검사합니다. `--gemini-full`은 15분을 실제 시계로 검사합니다. 두 검사 모두 Google 키와 실제 화면을 사용하지 않습니다. 실제 계정의 모델 응답은 위의 **화면 없이 응답 테스트**에서 별도로 확인하세요.

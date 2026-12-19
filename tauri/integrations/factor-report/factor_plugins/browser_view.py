"""FACTOR 계정 연결 브라우저 화면의 표현(정적 HTML + CSS)만 담당한다.

render()는 문서 문자열만 만든다. 응답 헤더·CSP·상태 코드·form·script는 호출부 책임이다.

호출부와의 약속
- title, message는 여기서 escape한다. content는 호출부가 만든 안전한 조각이며 그대로 넣는다.
- 문서의 첫 <p>는 항상 message다(전환 스크립트의 document.querySelector('p') 대상).
  그래서 브랜드 줄과 그 밖의 장식에는 <p>를 쓰지 않는다.
- <output>은 속성 없이 CSS 요소 선택자로만 꾸민다(<output>123456</output> 형태 유지).
- 외부 자원, 링크, 프레임, 스크립트를 추가하지 않는다.
  필요한 CSP는 style-src 'unsafe-inline'과 로고용 img-src data: 뿐이다.
"""

from html import escape

STYLE = """
*{box-sizing:border-box}
html{color-scheme:light;-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;
padding:24px 16px;background:#f5f5f6;color:#18191d;
font:16px/1.65 system-ui,-apple-system,"Segoe UI","Malgun Gothic","Apple SD Gothic Neo",sans-serif;
word-break:keep-all;overflow-wrap:anywhere}
main{width:100%;max-width:440px;padding:36px 36px 40px;background:#fff;
border:1px solid #e8e9ec;border-radius:20px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:36px;
font-size:14px;font-weight:600;line-height:1.2;color:#25262a}
.brand img{flex:none;width:28px;height:28px;border-radius:7px}
h1{margin:0 0 10px;font-size:24px;font-weight:700;line-height:1.3;letter-spacing:-.01em}
p{margin:0;color:#4d5059}
form{margin:0}
output{display:block;margin:28px 0 14px;padding:26px 8px 26px calc(8px + .22em);
background:#f1f5fc;border:1px solid #d5e0f5;border-radius:16px;color:#18191d;
font:700 44px/1.1 ui-monospace,"Cascadia Mono",Consolas,"SF Mono",Menlo,monospace;
font-variant-numeric:tabular-nums;letter-spacing:.22em;text-align:center;
white-space:nowrap;-webkit-user-select:all;user-select:all}
output+p{font-size:14px;line-height:1.5;color:#666a72;text-align:center}
@media (max-width:420px){
body{padding:12px;place-items:start center}
main{padding:28px 20px 30px;border-radius:16px}
.brand{margin-bottom:28px}
h1{font-size:21px}
output{margin-top:24px;padding:22px 4px 22px calc(4px + .16em);font-size:36px;letter-spacing:.16em}
}
@media (max-width:300px){output{font-size:28px}}
@media (forced-colors:active){main,output{border-color:CanvasText}}
@media print{body{background:#fff}main{border:0}}
"""


def render(title: str, message: str, content: str, logo: str) -> str:
    mark = (
        '<img src="' + escape(logo, quote=True) + '" alt="" width="28" height="28">'
        if logo
        else ""
    )
    return (
        '<!doctype html><html lang="ko"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        "<title>FACTOR 계정 연결</title><style>" + STYLE + "</style>"
        '<main><div class="brand">' + mark + "<span>FACTOR Desktop</span></div>"
        "<h1>" + escape(title) + "</h1><p>" + escape(message) + "</p>" + content + "</main></html>"
    )

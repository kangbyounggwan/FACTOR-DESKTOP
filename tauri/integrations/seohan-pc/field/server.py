"""Single-operation, read-only Seohan Windows MCP server for the paired FACTOR Desktop."""
from contextlib import redirect_stderr, redirect_stdout
import json
import os
import sys
import threading

from collector import Blocked, open_collector
from metrics import DAILY, read
import workday

TOOLS={
    "seohan_lms_target":(("lms",),"LMS 중복 순번을 제외한 생산 목표량"),
    "seohan_spc_selfcheck":(("spc",),"SPC 지정 라인 자주검사 상세 건수"),
    "seohan_live_check":(("lms","spc"),"LMS와 SPC 원천 조회 및 교차 검산"),
    workday.TOOL:(("lms","spc"),"작업일·라인별 LMS 목표량 및 SPC 자주검사 NG 항목, 최대 세 질문"),
}
PROTOCOLS=("2025-11-25","2025-06-18","2025-03-26","2024-11-05")
PERIOD={"type":"object","properties":{"period":{"type":"string","enum":list(DAILY)}},"required":["period"],"additionalProperties":False}
SCHEMA=[{"name":name,"description":desc,"annotations":{"readOnlyHint":True,"destructiveHint":False,"idempotentHint":True},
         "inputSchema":workday.SCHEMA if name == workday.TOOL else PERIOD} for name,(_,desc) in TOOLS.items()]
REASONS={
 "collector":"바탕 화면에서 서한 수집기와 암호화 보관함을 확인하세요.",
 "spc_module":"서한 SPC 수집기 파일을 찾지 못했습니다.",
 "spc_locked":"수집기에 등록된 SPC 조회 권한을 확인하세요.",
 "unsafe_path":"로컬 PC의 서한 수집기 원본만 지원합니다.",
 "locked":"수집기 잠금 해제를 확인하세요. 다시 시도하려면 새로 조회하세요.",
 "cancelled":"현장 잠금 해제를 취소했습니다.",
 "driver":"수집기와 호환되는 데이터베이스 드라이버가 필요합니다.",
 "failed":"조회에 실패했습니다. 현장 연결과 조회 권한을 확인하세요.",
 "changed":"두 집계가 일치하지 않습니다. 수집 완료 후 다시 확인하세요.",
 "incomplete":"목표 수량이 비어 있는 행이 있습니다.",
 "empty":"선택한 기간에 집계할 자료가 없습니다.",
 "too_many":"항목이 너무 많아 전체 결과를 검증할 수 없습니다.",
 "invalid":"지원하지 않는 현장 요청입니다.",
 "denied":"이 PC의 전용 채널에서만 조회할 수 있습니다.",
}

def describe(source, result):
    prefix="LMS" if source=="lms" else "SPC"
    if result["status"]!="verified":
        return prefix+" · "+REASONS[result["status"]]
    key="생산 목표량" if source=="lms" else "자주검사 상세"
    unit="개" if source=="lms" else "건"
    return f'{prefix} · {result["date"]} · {key} {result["value"]:,}{unit} · 검산 일치'

def classify(exc):
    if isinstance(exc,Blocked) and exc.args and exc.args[0] in REASONS:return exc.args[0]
    if isinstance(exc,(ImportError,ModuleNotFoundError)):return "driver"
    return "failed"

def query_workdays(args, collector):
    queries = workday.parse(args)
    sources = tuple(dict.fromkeys(workday.source_of(m) for m, _, _ in queries))
    rows = [{"metric":m,"date":stamp,"line":line} for m,stamp,line in queries]
    try:
        with collector(sources) as connect:
            for row, query in zip(rows, queries):
                try:
                    row.update(workday.read_day(connect, *query))
                except (Exception, SystemExit) as exc:
                    row["status"] = classify(exc)
    except (Exception, SystemExit) as exc:
        rows = [dict(metric=m,date=d,line=line,status=classify(exc)) for m,d,line in queries]
    return {"isError": any(r["status"]!="verified" for r in rows),
            "content":[{"type":"text","text":workday.render(rows,REASONS)}],
            "structuredContent":{"workdays":rows}}

def query(tool,period,collector=open_collector):
    if tool == workday.TOOL:
        return query_workdays(period,collector)
    sources=TOOLS[tool][0]
    answers={}
    try:
        with collector(sources) as connect:
            for src in sources:
                try:
                    answers[src]=read(src,period,connect)
                except (Exception,SystemExit) as exc:
                    answers[src]={"status":classify(exc)}
    except (Exception,SystemExit) as exc:
        answers={k:{"status":classify(exc)} for k in sources}
    ok=all(o["status"]=="verified" for o in answers.values())
    # Verification-only tool deliberately returns no quantities or identifiers.
    if tool=="seohan_live_check":
        for o in answers.values():
            o.pop("value",None)
            o.pop("rows",None)
        lines=[f'{k.upper()} · {v["date"]} · 실자료 확인 · 두 집계 일치'
               if v["status"]=="verified" else describe(k,v) for k,v in answers.items()]
    else:
        lines=[describe(k,v) for k,v in answers.items()]
    return {"isError":not ok,"content":[{"type":"text","text":"\n".join(lines)}],
            "structuredContent":{"period":period,"sources":answers}}

def protocol(req,state,run=query):
    if not isinstance(req,dict) or req.get("jsonrpc")!="2.0":return None
    method=req.get("method")
    params=req.get("params",{})
    if method=="notifications/initialized" and state.get("phase")=="negotiating":
        state["phase"]="ready"
        return None
    if "id" not in req or type(req["id"]) not in (int,str):return None
    reply={"jsonrpc":"2.0","id":req["id"]}
    def fail(code):
        return {**reply,"error":{"code":code,"message":"Invalid or unavailable operation"}}
    if not isinstance(params,dict):return fail(-32602)
    if method=="initialize" and not state:
        version=params.get("protocolVersion")
        result={"protocolVersion":version if version in PROTOCOLS else PROTOCOLS[0],
                "serverInfo":{"name":"factor-seohan-live","version":"1.0.0"},"capabilities":{"tools":{}}}
        state["phase"]="negotiating"
    elif method=="ping":result={}
    elif state.get("phase")!="ready":return fail(-32600)
    elif method=="tools/list":
        result={"tools":SCHEMA}
    elif method=="tools/call":
        name=params.get("name")
        args=params.get("arguments")
        if (not isinstance(name,str) or name not in TOOLS or not isinstance(args,dict)
            or set(params)-{"name","arguments","_meta"}):
            return fail(-32602)
        if name == workday.TOOL:
            try:
                workday.parse(args)
            except ValueError:
                return fail(-32602)
            value = args
        elif set(args)=={"period"} and args["period"] in DAILY:
            value = args["period"]
        else:
            return fail(-32602)
        state["phase"]="done"
        result=run(name,value)
    else:return fail(-32601)
    return {**reply,"result":result}

def drivers():
    # Offline packaging check. Never imports site files or opens a connection.
    import pymssql
    import mysql.connector
    import mysql.connector.locales.eng.client_error
    import mysql.connector.plugins.caching_sha2_password
    import mysql.connector.plugins.mysql_native_password
    import pyarrow.parquet
    import boto3
    import dotenv
    import tkinter
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    return 0

def guard_lifetime():
    # One-file PyInstaller runs a bootloader and the worker. If the parent
    # is cancelled, do not leave its worker or password dialog running.
    import ctypes
    parent=os.getppid()
    if parent<=0:return False
    kernel=ctypes.WinDLL("kernel32",use_last_error=True)
    kernel.OpenProcess.restype=ctypes.c_void_p
    wait=kernel.OpenProcess(0x00100000,False,parent) # SYNCHRONIZE only
    if not wait:return False
    def monitor():
        # A read has a separate 210s budget on the desktop. Closing the
        # parent or exceeding this outer limit also closes the field worker.
        kernel.WaitForSingleObject(ctypes.c_void_p(wait),225000)
        os._exit(2)
    threading.Thread(target=monitor,daemon=True).start()
    return True

def serve():
    if sys.argv[1:]==["--check-drivers"]:
        return drivers()
    # Keep the protocol descriptors private even when the collector uses print/input.
    if len(sys.argv)!=2 or sys.argv[1]!="--seohan-stdio":return 2
    if getattr(sys,"frozen",False) and not guard_lifetime():return 2
    with os.fdopen(os.dup(1),"wb",buffering=0) as output,os.fdopen(os.dup(0),"rb") as requests,open(os.devnull,"r+") as null:
        for fd in (0,1,2):os.dup2(null.fileno(),fd)
        with redirect_stdout(null), redirect_stderr(null):
            state={}
            for _ in range(32):
                line=requests.readline(65537)
                if not line or len(line)>65536 or not line.endswith(b"\n"):return 0
                try:reply=protocol(json.loads(line),state)
                except (Exception,SystemExit):return 1
                if reply is not None:
                    output.write(json.dumps(reply,ensure_ascii=True,separators=(",",":")).encode("ascii")+b"\n")
            return 0

if __name__=="__main__":raise SystemExit(serve())

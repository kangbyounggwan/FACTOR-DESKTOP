"""Use only the two on-site connectors. Never run a collector job or export its environment."""
import contextlib
import ctypes
import getpass
import importlib.util
import os
from pathlib import Path
import sys

class Blocked(Exception):
    pass

def find_store(desktop):
    base=Path(desktop)/"sample_connector"
    matches=[]
    for directory in (base/"sample_connector",base):
        files=[directory/n for n in ("sample_plan_connection.py","example-store.enc")]
        if all(p.is_file() for p in files):
            if any(p.is_symlink() or p.is_junction() for p in [base,directory,*files]):
                raise Blocked("unsafe_path")
            matches.append(directory)
    if len(matches)!=1:
        raise Blocked("collector")
    return matches[0]

def known_desktop():
    # CSIDL_DESKTOPDIRECTORY. Do not search other accounts, network shares or the current directory.
    out=ctypes.create_unicode_buffer(32768)
    if ctypes.windll.shell32.SHGetFolderPathW(None,0x10,None,0,out)!=0 or not out.value:
        raise Blocked("collector")
    path=Path(out.value)
    if not path.is_absolute() or ctypes.windll.kernel32.GetDriveTypeW(path.anchor)!=3:
        raise Blocked("unsafe_path")
    return path

def local_module(root,name):
    path=root/(name+".py")
    if not path.is_file() or path.is_symlink() or path.resolve().parent!=root.resolve():
        raise Blocked("spc_module" if name=="sample_quality_connection" else "collector")
    spec=importlib.util.spec_from_file_location(name,path)
    if spec is None or spec.loader is None:
        raise Blocked("collector")
    obj=importlib.util.module_from_spec(spec)
    sys.modules[name]=obj
    spec.loader.exec_module(obj)
    return obj

def ask():
    # This UI runs entirely on the customer PC. No IPC prompt, value or diagnostic log.
    import tkinter as tk
    ui=tk.Tk()
    ui.title("FACTOR  ·  서한 수집기 잠금 해제")
    ui.resizable(False,False)
    ui.configure(bg="white")
    f=tk.Frame(ui,padx=26,pady=25,bg="white")
    f.pack()
    def label(text,size,bold=False):
        tk.Label(f,text=text,justify="left",font=("Malgun Gothic",size,"bold" if bold else "normal"),
                 bg="white",fg="#181818").pack(anchor="w",pady=(0,8))
    label("서한 수집기 잠금 해제",14,True)
    label("이 PC의 LMS·SPC 수집기 마스터 비밀번호를 입력하세요.\n조회 한 번에만 사용하며 저장하거나 전송하지 않습니다.",10)
    entry=tk.Entry(f,show="●",font=("Malgun Gothic",13),relief="solid",bd=1,exportselection=False)
    entry.pack(fill="x",ipady=4,pady=(8,18))
    # Prevent value copying/cutting. No use of the clipboard for authentication.
    for key in ("<<Copy>>","<<Cut>>"):
        entry.bind(key,lambda event:"break")
    result=[]
    def accept(*_):
        if not entry.get():return
        result.append(entry.get())
        entry.delete(0,"end")
        ui.destroy()
    controls=tk.Frame(f,bg="white")
    controls.pack(fill="x")
    tk.Button(controls,text="잠금 해제",command=accept,fg="white",bg="#171717",
              relief="flat",font=("Malgun Gothic",10),padx=14,pady=4).pack(side="right")
    tk.Button(controls,text="취소",command=ui.destroy,relief="flat",bg="white",
              font=("Malgun Gothic",10),padx=14,pady=4).pack(side="right",padx=(0,8))
    ui.update_idletasks()
    ui.geometry("+%d+%d"%((ui.winfo_screenwidth()-ui.winfo_reqwidth())//2,(ui.winfo_screenheight()-ui.winfo_reqheight())//2))
    ui.bind("<Escape>",lambda _:ui.destroy())
    entry.bind("<Return>",accept)
    ui.attributes("-topmost",True)
    ui.after(150,entry.focus_force)
    ui.after(150000,ui.destroy)
    ui.mainloop()
    if not result:
        raise Blocked("cancelled")
    return result.pop()

def deny_prompt(*args,**kwargs):
    raise Blocked("locked")

def require_site_session():
    # Check only for the current interactive operator window. Do not map any key material here.
    kernel=ctypes.WinDLL("kernel32",use_last_error=True)
    kernel.OpenFileMappingW.restype=ctypes.c_void_p
    kernel.OpenFileMappingW.argtypes=[ctypes.c_uint32,ctypes.c_int,ctypes.c_wchar_p]
    handle=kernel.OpenFileMappingW(4,False,"Local\\FACTOR-Seohan-PC-v1")
    if not handle:
        raise Blocked("denied")
    kernel.CloseHandle(ctypes.c_void_p(handle))

@contextlib.contextmanager
def open_collector(sources):
    if sys.platform!="win32":
        raise Blocked("collector")
    require_site_session()
    root=find_store(known_desktop())
    sys.dont_write_bytecode=True
    getpass.getpass=deny_prompt
    os.chdir(root)
    # Prevent the cloud libraries used by the independent collector from attempting metadata lookup.
    os.environ["AWS_EC2_METADATA_DISABLED"]="true"
    try:
        lms=local_module(root,"sample_plan_connection")
        if not callable(getattr(lms,"load_secrets",None)) or not callable(getattr(lms,"connect_src",None)):
            raise Blocked("collector")
        # Only the collector handles its own encrypted store. Never inspect other processes or saved logins.
        if not os.environ.get("SAMPLE_CONNECTOR_KEY"):
            os.environ["SAMPLE_CONNECTOR_KEY"]=ask()
        try:
            lms.load_secrets()
        except (Exception,SystemExit):
            raise Blocked("locked") from None
        finally:
            os.environ.pop("SAMPLE_CONNECTOR_KEY",None)
        # Nothing is uploaded. Clear unrelated provider settings from the one-shot process.
        for name in tuple(os.environ):
            if name.upper().startswith(("AWS_","S3_")):
                os.environ.pop(name,None)
        def connect(source):
            require_site_session()
            if source not in sources:raise Blocked("invalid")
            if source=="lms":
                conn=lms.connect_src()
                try:
                    conn.autocommit=True
                    return conn,conn.cursor()
                except Exception:
                    conn.close()
                    raise
            if source=="spc":
                if not os.environ.get("EXAMPLE_INSPECTION_PASSWORD"):
                    raise Blocked("spc_locked")
                return local_module(root,"sample_quality_connection").connect()
            raise Blocked("invalid")
        yield connect
    finally:
        for key in ("SAMPLE_PLAN_PASSWORD","SAMPLE_CONNECTOR_KEY","EXAMPLE_INSPECTION_PASSWORD"):
            os.environ.pop(key,None)

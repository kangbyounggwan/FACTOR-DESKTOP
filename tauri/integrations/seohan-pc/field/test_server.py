import json
import sqlite3
import subprocess
import sys
import os
import unittest
from pathlib import Path
from contextlib import contextmanager
from datetime import date, timedelta
from tempfile import TemporaryDirectory
from unittest.mock import patch
from collector import Blocked, find_store
from metrics import read, days, aggregate, KST, datetime
from server import protocol, query, TOOLS

class Cursor:
    def __init__(self,db,spc):
        self.c=db.cursor()
        self.spc=spc
    def execute(self,sql,args):
        assert sql.strip().startswith("SELECT") and ";" not in sql and all(type(a) is str for a in args)
        self.c.execute(sql.replace("COUNT_BIG","COUNT").replace("%s","?"),args)
    def fetchall(self):
        rows=self.c.fetchall()
        if not self.spc:return rows
        return [dict(zip([d[0] for d in self.c.description],row)) for row in rows]
    def close(self):self.c.close()

def build_db(day):
    cx=sqlite3.connect(":memory:")
    cx.executescript("""
    CREATE TABLE demo_production_target(work_date,line_nm,shift,item_no,seq_no,target_qty,is_latest);
    CREATE TABLE TB_SAMPLE_DETAIL(SITE_CODE,PLANT_ID,WORKDAY,LINE_ID,SHIFT_ID,BATCH_ID,SAMPLES);
    CREATE TABLE TB_SAMPLE_HEADER(SITE_CODE,PLANT_ID,WORKDAY,LINE_ID,SHIFT_ID,BATCH_ID);
    """)
    key=day.isoformat()
    for row in [
        ("A","D",1,1,100,1),("A","D",1,2,1001,1),("A","D",1,0,1500,0),
        ("A","D",2,2,300,1),("A","N",1,1,20,1),("B","N",1,1,80,1)
    ]:cx.execute("INSERT INTO demo_production_target VALUES(?,?,?,?,?,?,?)",(key,*row))
    for i,(fact,line,count,header) in enumerate([
        ("1","P91A",2,True),("2","P91B",1,True),("3","P92C",1,True),
        ("2","P91B",0,True),("1","P92C",1,False),("4","P91B",1,True),("1","XX",1,True)
    ]):
        fields=("9000",fact,key,line,"A",i)
        cx.execute("INSERT INTO TB_SAMPLE_DETAIL VALUES(?,?,?,?,?,?,?)",(*fields,count))
        if header:cx.execute("INSERT INTO TB_SAMPLE_HEADER VALUES(?,?,?,?,?,?)",fields)
    return cx

def connector(day):
    def connect(src):
        cx=build_db(day)
        return cx,Cursor(cx,src=="spc")
    return connect

@contextmanager
def fixture(sources):
    yield connector(datetime.now(KST).date()-timedelta(days=2))

class Checks(unittest.TestCase):
    d=date(2026,12,12)
    def test_lms_plan(self):
        self.assertEqual(read("lms","today",connector(self.d),self.d),
                         {"status":"verified","date":"2026-12-12","value":500,"rows":4})
    def test_spc_sampling(self):
        self.assertEqual(read("spc","today",connector(self.d),self.d),
                         {"status":"verified","date":"2026-12-12","value":3,"rows":3})
    def test_bounded(self):
        self.assertEqual(len(days("latest",self.d)),7)
        with self.assertRaises(ValueError):days("today' OR 1",self.d)
        self.assertEqual(read("lms","today",connector(self.d),self.d+timedelta(days=1))["status"],"empty")
        for s in ("lms","spc"):
            self.assertEqual(read(s,"latest",connector(self.d),self.d+timedelta(days=6))["status"],"verified")
            self.assertEqual(read(s,"latest",connector(self.d),self.d+timedelta(days=7))["status"],"empty")
    def test_changes(self):
        with build_db(self.d) as db:
            cur=Cursor(db,False)
            with patch.object(cur,"fetchall",side_effect=[[(2,2,4)],[(2,5)]]):
                self.assertEqual(aggregate(cur,"lms",self.d),{"status":"changed"})
            with patch.object(cur,"fetchall",side_effect=[[(2,1,4)]]):
                self.assertEqual(aggregate(cur,"lms",self.d),{"status":"incomplete"})
            with patch.object(cur,"fetchall",side_effect=[[{"n":5}],[{"n":3},{"n":1}]]):
                self.assertEqual(aggregate(cur,"spc",self.d),{"status":"changed"})
    def test_verify_discloses_no_quantities(self):
        result=query("seohan_live_check","latest",fixture)
        self.assertFalse(result["isError"])
        sources=result["structuredContent"]["sources"]
        self.assertEqual(set(sources),{"lms","spc"})
        self.assertTrue(all(set(v)=={"date","status"} and v["status"]=="verified" for v in sources.values()))
        self.assertNotIn("500",result["content"][0]["text"])
        self.assertTrue(query("seohan_live_check","today",fixture)["isError"])
    def test_partial_error_hides_diagnostic(self):
        @contextmanager
        def erroring(sources):
            def connect(src):
                if src=="spc":raise OSError("sensitive-driver-message")
                return connector(datetime.now(KST).date())(src)
            yield connect
        result=query("seohan_live_check","today",erroring)
        self.assertTrue(result["isError"])
        self.assertNotIn("sensitive-driver-message",str(result))
        self.assertEqual(result["structuredContent"]["sources"]["lms"]["status"],"verified")
    def test_catalog(self):
        state={}
        def step(method,params=None,notify=False):
            packet={"jsonrpc":"2.0","method":method,"params":params or {}}
            if not notify:packet["id"]=3
            return protocol(packet,state,lambda tool,period:query(tool,period,fixture))
        self.assertIn("error",step("tools/list"))
        self.assertIn("result",step("initialize"))
        self.assertIn("error",step("tools/list"))
        step("notifications/initialized",notify=True)
        self.assertEqual({t["name"] for t in step("tools/list")["result"]["tools"]},set(TOOLS))
        for name,args in [
            ("run_sql",{}),("seohan_live_check",{"period":"latest","sql":"SELECT 1"}),
            ("seohan_live_check",{"period":"all"}),("seohan_live_check",{"period":[]})
        ]:self.assertIn("error",step("tools/call",{"name":name,"arguments":args}))
        params={"name":"seohan_live_check","arguments":{"period":"latest"}}
        self.assertFalse(step("tools/call",params)["result"]["isError"])
        self.assertIn("error",step("tools/call",params))
    def test_fixed_location(self):
        with TemporaryDirectory() as d:
            location=Path(d)/"sample_connector"
            with self.assertRaises(Blocked):find_store(d)
            for root in (location,location/"sample_connector"):
                root.mkdir()
                (root/"example-store.enc").touch()
                (root/"sample_plan_connection.py").touch()
                if root==location:self.assertEqual(find_store(d),root)
            with self.assertRaises(Blocked):find_store(d)
    def test_stdio(self):
        binary=__import__("os").environ.get("FACTOR_TEST_FIELD_BINARY")
        cmd=[binary] if binary else [sys.executable,"-B",str(Path(__file__).with_name("server.py"))]
        packets=[{"method":"initialize","id":1},{"method":"notifications/initialized"},{"method":"tools/list","id":2},
                 {"method":"tools/call","id":3,"params":{"name":"seohan_live_check","arguments":{"period":"bad"}}}]
        res=subprocess.run(cmd+["--seohan-stdio"],capture_output=True,timeout=40,check=True,
            input=b"".join((json.dumps({"jsonrpc":"2.0",**p})+"\n").encode() for p in packets))
        self.assertEqual(res.stderr,b"")
        lines=[json.loads(line) for line in res.stdout.splitlines()]
        self.assertEqual([s["id"] for s in lines],[1,2,3])
        self.assertEqual({e["name"] for e in lines[1]["result"]["tools"]},set(TOOLS))
        self.assertEqual(lines[2]["error"]["code"],-32602)

    @unittest.skipUnless(sys.platform=="win32","Windows collector")
    def test_authorized_collector_receives_only_expected_queries(self):
        # No live endpoints, credentials or real collector are involved.
        here=Path.cwd()
        with TemporaryDirectory() as d, patch.dict(os.environ,{},clear=False), \
             patch("collector.known_desktop",return_value=Path(d)), \
             patch("collector.require_site_session") as guard, \
             patch("collector.ask",return_value="test-input"), \
             patch("collector.getpass.getpass"),patch.dict(sys.modules),patch.object(sys,"dont_write_bytecode",True):
            os.environ.pop("SAMPLE_CONNECTOR_KEY",None)
            loc=Path(d)/"sample_connector"/"sample_connector"
            loc.mkdir(parents=True)
            (loc/"example-store.enc").touch()
            (loc/"sample_plan_connection.py").write_text("""import os
from test_server import datetime,KST,connector
def load_secrets():
    assert os.environ.get('SAMPLE_CONNECTOR_KEY')=='test-input'
    os.environ.update(EXAMPLE_INSPECTION_PASSWORD='mock',AWS_ACCESS_KEY_ID='test-only')
class Wrap:
    def __init__(self):self.db,self.cur=connector(datetime.now(KST).date())('lms')
    def cursor(self):return self.cur
    def close(self):self.db.close()
def connect_src():
    assert 'SAMPLE_CONNECTOR_KEY' not in os.environ
    assert 'AWS_ACCESS_KEY_ID' not in os.environ
    return Wrap()
""",encoding="utf8")
            (loc/"sample_quality_connection.py").write_text("""import os
from test_server import datetime,KST,connector
def connect():
    assert 'SAMPLE_CONNECTOR_KEY' not in os.environ
    assert os.environ['EXAMPLE_INSPECTION_PASSWORD']=='mock'
    return connector(datetime.now(KST).date())('spc')
""",encoding="utf8")
            try:
                result=query("seohan_live_check","today")
                self.assertFalse(result["isError"],result)
                self.assertEqual(guard.call_count,3)
                self.assertNotIn("EXAMPLE_INSPECTION_PASSWORD",os.environ)
                self.assertNotIn("mock",str(result))
            finally:
                os.chdir(here)

if __name__=="__main__":unittest.main()

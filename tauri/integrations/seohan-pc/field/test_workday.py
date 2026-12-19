import hashlib
import json
import unittest
from contextlib import contextmanager
from datetime import date
from unittest.mock import patch
from test_server import build_db, Cursor
from server import protocol, query
from collector import Blocked
import workday

ARGS = {"first":"LMS_TARGET 2026-11-25 P91A","second":"SPC_NG 2026-11-25 P91A",
        "third":"SPC_NG 2026-11-09 P92C"}

def db_for(src):
    cx = build_db(date(2026,11,24))
    # Deliberately different from any historical answer. Distinguish day, line,
    # shift, stale plan, nominal extra sequence, duplicate master and overlapping inspection flags.
    cx.executescript("""
    INSERT INTO demo_production_target VALUES
    ('2026-11-25','P91A','D',1,1,44,1),('2026-11-25','P91A','D',1,2,999,1),
    ('2026-11-25','P91A','N',1,1,34,1),('2026-11-26','P91A','N',1,1,7,1),
    ('2026-11-25','P91B','D',1,1,100,1),('2026-11-25','P91A','D',1,0,444,0);
    ALTER TABLE TB_SAMPLE_DETAIL ADD COLUMN CHECK_ITEM;
    ALTER TABLE TB_SAMPLE_DETAIL ADD COLUMN IS_FAIL;
    ALTER TABLE TB_SAMPLE_DETAIL ADD COLUMN IS_OVER;
    ALTER TABLE TB_SAMPLE_HEADER ADD COLUMN CHECK_ID;
    CREATE TABLE TB_SAMPLE_CODES(AREA_ID,CHECK_ID,ITEM_ID,NAME,REVISION_DATE);
    INSERT INTO TB_SAMPLE_CODES VALUES
    ('P92C','ABC','20','이전 버전',1),('P92C','ABC','20','검사 항목 (LH)',2),
    ('P91A','ABC','20','P91A 검사면',3),('P92C','XYZ','20','다른 품번',3);
    """)
    for i,(day,line,xcnt,ng,field) in enumerate([
        ('25','P91A',1,'N',20),('25','P91A',1,'N',20),('25','P91A',0,'Y',20),
        ('09','P92C',1,'Y',20),('09','P92C',2,'Y ',20),('09','P92C',1,'N',20),
        ('09','P92C',1,'Y',21),('10','P92C',1,'Y',20),('09','P91A',1,'Y',20),
    ]):
        key = ('9000','1','2026-11-'+day,line,'A',100+i)
        cx.execute("INSERT INTO TB_SAMPLE_HEADER VALUES(?,?,?,?,?,?,?)",(*key,'ABC'))
        cx.execute("INSERT INTO TB_SAMPLE_DETAIL VALUES(?,?,?,?,?,?,?,?,?,?)",(*key,xcnt,str(field),ng,'Y'))
    return cx, Cursor(cx,src=="spc")

class Workday(unittest.TestCase):
    def test_query_real_statements_one_unlock(self):
        calls = []
        @contextmanager
        def open_db(sources):
            calls.append(sources)
            yield db_for
        out = query(workday.TOOL,ARGS,open_db)
        self.assertEqual(calls,[("lms","spc")])
        self.assertFalse(out["isError"], out["content"])
        results = out["structuredContent"]["workdays"]
        self.assertEqual([r['value'] for r in results],[78,2,4])
        self.assertEqual(results[1]["total"],2)
        self.assertEqual((results[1]["fail_rows"],results[1]["ov_only"]),(0,2))
        self.assertEqual(results[1]["items"],{"P91A 검사면":2})
        self.assertEqual(results[2]["total"],4)
        self.assertEqual((results[2]["fail_rows"],results[2]["ov_only"]),(3,1))
        self.assertEqual(results[2]["items"],{"검사 항목 (LH)":3,"항목명 미등록":1})
        self.assertIn("IS_OVER만 Y인 2건",str(out))
        self.assertNotIn("P91A 검사면",results[2]["items"])
        for phrase in ["ABC","이전 버전","다른 품번"]:
            self.assertNotIn(phrase,str(out))
    def test_report_flags_are_a_union_not_a_sum(self):
        db,cur=db_for("spc")
        try:
            # Include unmeasured, unknown, padded and both-Y values.
            db.execute("DELETE FROM TB_SAMPLE_DETAIL")
            db.execute("DELETE FROM TB_SAMPLE_HEADER")
            flags=[("Y","Y"),("Y ","N"),("X"," Y"),("N","X"),("X","X"),
                   (None,"Y"),("N",None),("N","N"),("X","N"),(None,None)]
            for i,(ng,ov) in enumerate(flags):
                key=("9000","1","2026-11-25","P91A","D",i)
                db.execute("INSERT INTO TB_SAMPLE_HEADER VALUES(?,?,?,?,?,?,?)",(*key,"ABC"))
                db.execute("INSERT INTO TB_SAMPLE_DETAIL VALUES(?,?,?,?,?,?,?,?,?,?)",(*key,1,"20",ng,ov))
            out=workday.inspection(cur,"2026-11-25","P91A")
            self.assertEqual(out["status"],"verified")
            self.assertEqual((out["total"],out["value"],out["fail_rows"],out["ov_only"]),(10,4,2,2))
            self.assertEqual(sum(out["items"].values()),4)
            db.execute("UPDATE TB_SAMPLE_DETAIL SET IS_FAIL='X', IS_OVER='N'")
            out=workday.inspection(cur,"2026-11-25","P91A")
            self.assertEqual((out["status"],out["value"],out["items"]),("verified",0,{}))
            self.assertIn("NG로 등록된 항목이 없습니다",workday.render([dict(out,metric="SPC_NG",date="2026-11-25",line="P91A")],{}))
        finally:
            db.close()

    def test_missing_is_not_zero(self):
        for metric,line in [("LMS_TARGET","P91A"),("SPC_NG","P92C")]:
            self.assertEqual(workday.read_day(db_for,metric,"2026-11-11",line),{"status":"empty"})
    def test_refuse_invalid_scope(self):
        for bad in [None,12,[],{},{"second":ARGS["first"]},{**ARGS,"extra":1},
                    {"first":ARGS["second"],"second":ARGS["second"]},
                    *({"first":q} for q in [None,"LMS_TARGET 2026-11-25 P92C","SPC_NG 2026-11-25 P91D",
                    "SPC_NG 2026-11-31 P91A","SPC_NG 2026-11-25 P92C\n","SPC_NG 2026-08-09 P92C",
                    "SPC_NG 9999-11-25 P91A","SELECT 2026-11-25 P91A","SPC_NG 2026-11-25 P91A AND",{}])]:
            with self.assertRaises(ValueError):workday.parse(bad,date(2026,12,14))
            state = {"phase":"ready"}
            res=protocol({"id":3,"jsonrpc":"2.0","method":"tools/call",
                "params":{"name":workday.TOOL,"arguments":bad}},state,lambda *_:self.fail("executed"))
            self.assertEqual(res['error']['code'],-32602)
            self.assertEqual(state['phase'],'ready')
    def test_schema_and_wire(self):
        digest=hashlib.sha256(json.dumps(workday.SCHEMA,separators=(',',':'),sort_keys=True).encode()).hexdigest()
        self.assertEqual(digest,"e413326bd161f53ab0224a773c3dac165a3c2516c8e9ade14ecd26de1b72f915")
        state={"phase":"ready"}
        packet={"jsonrpc":"2.0","method":"tools/call","params":{"name":workday.TOOL,"arguments":ARGS},"id":1}
        res=protocol(packet,state,lambda t,a:(t,a))
        self.assertEqual(res['result'],(workday.TOOL,ARGS))
        self.assertIn("error",protocol(packet,state))
    def test_partial_and_error(self):
        @contextmanager
        def partial(sources):
            def connect(src):
                if src == "spc": raise Blocked("spc_locked")
                return db_for(src)
            yield connect
        out = query(workday.TOOL,ARGS,partial)
        self.assertTrue(out["isError"])
        self.assertEqual([r["status"] for r in out["structuredContent"]["workdays"]],
                         ["verified","spc_locked","spc_locked"])
        def deny(sources): raise ValueError("untrusted error detail")
        failed=query(workday.TOOL,ARGS,deny)
        self.assertTrue(failed["isError"])
        self.assertNotIn("untrusted",str(failed))
        self.assertNotIn("value",str(failed))
    def test_change_is_not_published(self):
        db,cur=db_for('spc')
        for rows in [[(1,1,"name",0)],[(3,2,"name",0)],[(2,1,"name",0)],
                     [(3,1,"name",1)],[(3,1,"name",2)]]:
            with patch.object(cur,"fetchall",side_effect=[[(3,1,1)],rows]):
                self.assertEqual(workday.inspection(cur,"2026-11-09","P92C"),{"status":"changed"})
        db.close()
        db,cur=db_for('lms')
        with patch.object(cur,"fetchall",side_effect=[[(3,3,10)],[(3,11)]]):
            self.assertEqual(workday.target(cur,"2026-11-25","P91A"),{"status":"changed"})
        db.close()
    def test_labels(self):
        self.assertEqual(workday.label('  검사 (RH) \r\nEnglish'),"검사 (RH)")
        self.assertEqual(workday.label('A\u202eB\x00C'),"ABC")
        self.assertEqual(workday.label(None),"항목명 미등록")
